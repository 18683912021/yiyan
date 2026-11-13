"""Run after migrations: python scripts/create_local_user.py --email you@example.com"""
import argparse
import asyncio
import getpass
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
load_dotenv(ROOT / ".env", override=False)

from app.db import close_db, init_db
from app.services.local_account import create_local_user


async def run(email, password):
    try:
        await init_db()
        await create_local_user(email, password)
    finally:
        await close_db()


def main():
    parser = argparse.ArgumentParser(description="仅本地开发：交互创建密码账号，不覆盖已有用户")
    parser.add_argument("--email", required=True)
    args = parser.parse_args()
    if os.getenv("LOCAL_DEV", "").lower() not in {"true", "1", "yes"}:
        parser.error("仅 LOCAL_DEV=true 允许创建本地演示账号")
    if not sys.stdin.isatty():
        parser.error("请在交互终端运行，密码通过隐藏输入读取")
    password = getpass.getpass("密码（至少 8 位）: ")
    if password != getpass.getpass("再次输入密码: "):
        parser.error("两次密码不一致")
    try:
        asyncio.run(run(args.email, password))
    except ValueError as exc:
        parser.error(str(exc))
    print("本地账号已创建。可在桌面端使用密码登录。")


if __name__ == "__main__":
    main()
