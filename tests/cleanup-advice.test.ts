import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCleanupPath } from '../src/cleanup-advice.ts';

test('uv cache may contain active MCP runtimes', () => {
  const a = classifyCleanupPath('C:/Users/example/AppData/Local/uv/cache/archive-v0/env/Scripts/python.exe');
  assert.equal(a?.level, 3);
  assert.equal(a?.role, 'RUNTIME_DEPENDENCY');
});
test('Windows live kernel dumps require confirmation', () => {
  assert.equal(classifyCleanupPath('C:/Windows/LiveKernelReports/example.dmp')?.level, 2);
  assert.equal(classifyCleanupPath('C:/Windows/System32/example.dmp'), null);
});
test('Intel setup is distinguished from DriverStore', () => {
  assert.equal(classifyCleanupPath('C:/Program Files/Intel/GfxDriverSetup-2027/Installer.exe')?.level, 2);
  assert.equal(classifyCleanupPath('C:/Windows/System32/DriverStore/FileRepository/example.sys'), null);
});
test('Unity downloaded installers require confirmation', () => {
  assert.equal(classifyCleanupPath('C:/Users/example/AppData/Roaming/UnityHub/downloads/UnitySetup64.exe')?.level, 2);
  assert.equal(classifyCleanupPath('C:/Users/example/AppData/Roaming/UnityHub/accounts.db'), null);
});
test('virtual disks remain protected', () => {
  assert.equal(classifyCleanupPath('C:/data/docker/wsl/disk.vhdx')?.level, 3);
  assert.equal(classifyCleanupPath('C:/data/project.txt'), null);
});
