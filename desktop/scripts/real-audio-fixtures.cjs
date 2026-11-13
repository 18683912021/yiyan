// Offline, fixed speech fixtures. No recording, network, provider or account access.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const SAMPLES = [
  { id: 'en-before-pause', language: 'en', voice: 'Samantha', text: 'Please create a database backup before the deployment.' },
  { id: 'en-after-resume', language: 'en', voice: 'Samantha', text: 'The meeting starts at nine thirty tomorrow.' },
  { id: 'zh-dual', language: 'zh', voice: 'Tingting', text: '请在部署之前创建数据库备份。' },
];

function pcmFromWave(wave) {
  if (wave.toString('ascii', 0, 4) !== 'RIFF' || wave.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Offline speech output is not WAV');
  let pcm; let format;
  for (let offset = 12; offset + 8 <= wave.length;) {
    const name = wave.toString('ascii', offset, offset + 4); const size = wave.readUInt32LE(offset + 4); const first = offset + 8;
    if (first + size > wave.length) throw new Error('Truncated WAV chunk');
    if (name === 'fmt ' && size >= 16) format = { encoding: wave.readUInt16LE(first), channels: wave.readUInt16LE(first + 2), rate: wave.readUInt32LE(first + 4), bits: wave.readUInt16LE(first + 14) };
    if (name === 'data') pcm = wave.subarray(first, first + size);
    offset = first + size + size % 2;
  }
  if (!format || format.encoding !== 1 || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16 || !pcm?.length) throw new Error('Speech fixture must be mono PCM16 at 16000 Hz');
  return pcm;
}

function waveFromPcm(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function prepareFixtures(directory) {
  if (process.platform !== 'darwin') throw new Error('This offline fixture generator requires macOS say and afconvert');
  await fs.mkdir(directory, { recursive: true });
  const fixtures = [];
  for (const sample of SAMPLES) {
    const aiff = path.join(directory, `${sample.id}.aiff`); const converted = path.join(directory, `${sample.id}.raw.wav`);
    try {
      execFileSync('/usr/bin/say', ['-v', sample.voice, '-r', '145', '-o', aiff, sample.text], { timeout: 30000, stdio: 'pipe' });
      execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, converted], { timeout: 30000, stdio: 'pipe' });
    } catch { throw new Error(`Offline speech generation failed for ${sample.id}; use an installed ${sample.voice} voice`); }
    const spoken = pcmFromWave(await fs.readFile(converted));
    // Small fixed margins protect the initial consonant while keeping stop/pause close to the tail.
    const pcm = Buffer.concat([Buffer.alloc(4800), spoken, Buffer.alloc(6400)]);
    const bytes = waveFromPcm(pcm); const file = path.join(directory, `${sample.id}.wav`);
    await fs.writeFile(file, bytes);
    await fs.rm(aiff); await fs.rm(converted);
    fixtures.push({ ...sample, file, duration_ms: pcm.length / 32, sample_rate: 16000, channels: 1, bits: 16, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  await fs.writeFile(path.join(directory, 'manifest.json'), `${JSON.stringify({ kind: 'offline-fixed-speech', fixtures }, null, 2)}\n`);
  return fixtures;
}

module.exports = { prepareFixtures, pcmFromWave, waveFromPcm, SAMPLES };
