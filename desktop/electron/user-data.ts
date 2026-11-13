import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// Changing the visible name must not silently abandon existing credentials.
// Tests supply their own directory and never inspect the user's profile.
const explicitDirectory = app.commandLine.hasSwitch('user-data-dir') ? app.commandLine.getSwitchValue('user-data-dir') : undefined;
if (explicitDirectory !== undefined && (!explicitDirectory || !path.isAbsolute(explicitDirectory))) throw new Error('显式用户数据目录必须是非空绝对路径');
const testDirectory = explicitDirectory ?? (!app.isPackaged ? process.env.TRANSLATION_USER_DATA_DIR : undefined);
if (testDirectory && !path.isAbsolute(testDirectory)) throw new Error('测试数据目录必须是绝对路径');
const legacyDirectories = ['audio-capture', 'AI面试助手'].map(name => path.join(app.getPath('appData'), name));
const directory = testDirectory ?? legacyDirectories.find(candidate => fs.existsSync(path.join(candidate, 'preferences.json'))) ?? legacyDirectories[0]!;
fs.mkdirSync(directory, { recursive: true });
app.setPath('userData', directory);
app.setName('AI 实时翻译助手');
