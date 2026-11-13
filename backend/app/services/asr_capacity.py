"""Atomic weighted leases. One audio track consumes one provider connection."""
import asyncio
import os
import time
import uuid

from app.redis import LOCAL_DEV, get_redis
from app.services.translation_asr import ASRError

ACQUIRE = """
local clock = redis.call('TIME')
local now = tonumber(clock[1]) + tonumber(clock[2])/1000000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local count = tonumber(ARGV[3])
if redis.call('ZCARD', KEYS[1]) + count > tonumber(ARGV[4]) then return 0 end
for i=1,count do redis.call('ZADD', KEYS[1], now+tonumber(ARGV[2]), ARGV[5]..':'..i) end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2])+10)
return 1
"""
RENEW = """
local clock = redis.call('TIME')
local now = tonumber(clock[1]) + tonumber(clock[2])/1000000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
for i=1,tonumber(ARGV[3]) do
  if not redis.call('ZSCORE', KEYS[1], ARGV[4]..':'..i) then return 0 end
end
for i=1,tonumber(ARGV[3]) do redis.call('ZADD', KEYS[1], now+tonumber(ARGV[2]), ARGV[4]..':'..i) end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2])+10)
return 1
"""


class CapacityLease:
    def __init__(self, pool, identity, count):
        self.pool, self.identity, self.count = pool, identity, count
        self.closed = False
        self.task = None

    def watch(self, on_lost):
        async def renew():
            while not self.closed:
                await asyncio.sleep(20)
                try:
                    valid = await self.pool.renew(self)
                except Exception:
                    valid = False
                if not valid:
                    on_lost()  # schedules recovery without awaiting its own cleanup
                    return
        self.task = asyncio.create_task(renew())

    async def close(self):
        if self.closed:
            return
        self.closed = True
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        await self.pool.release(self)


class ASRCapacity:
    def __init__(self, limit, *, local=None):
        self.limit = limit
        self.local = LOCAL_DEV if local is None else local
        self.key = "asr:capacity:" + os.getenv("ASR_CAPACITY_NAMESPACE", "translation-tencent")
        self.active = {}
        self.lock = asyncio.Lock()

    async def acquire(self, count):
        identity = uuid.uuid4().hex
        if self.local:
            async with self.lock:
                if sum(self.active.values()) + count > self.limit:
                    raise ASRError("ASR_CONCURRENCY_LIMIT")
                self.active[identity] = count
        else:
            try:
                redis = await get_redis()
                accepted = await redis.eval(ACQUIRE, 1, self.key, time.time(), 60, count, self.limit, identity)
            except Exception:
                raise ASRError("ASR_CAPACITY_UNAVAILABLE") from None
            if not accepted:
                raise ASRError("ASR_CONCURRENCY_LIMIT")
        return CapacityLease(self, identity, count)

    async def renew(self, lease):
        if self.local:
            return lease.identity in self.active
        redis = await get_redis()
        return bool(await redis.eval(RENEW, 1, self.key, time.time(), 60, lease.count, lease.identity))

    async def release(self, lease):
        if self.local:
            async with self.lock:
                self.active.pop(lease.identity, None)
        else:
            # If Redis is unavailable, the bounded lease expires rather than leaks.
            try:
                redis = await get_redis()
                await redis.zrem(self.key, *(f"{lease.identity}:{i}" for i in range(1, lease.count + 1)))
            except Exception:
                pass
