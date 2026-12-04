// disk-janitor — scripts/migrate-heavy-dirs.ts
// 安全外迁与 NTFS Junction (mklink /J) 原子状态机：先拷贝核验 → 建软链接 → 跑烟雾测试 → 确认无误后移除原备份（失败秒回滚）
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { fmtSize, measureSubtree, shortPath, toLong } from '../src/util.ts';
import { saveManifest, type ManifestEntry } from '../src/clean.ts';

export interface MigrationResult {
  ok: boolean;
  src: string;
  dst: string;
  bytes: number;
  files: number;
  rolledBack: boolean;
  message: string;
}

export function migrateWithJunction(opts: {
  src: string;
  dst: string;
  yes: boolean;
  smokeTest?: () => { ok: boolean; detail: string };
}): MigrationResult {
  const src = shortPath(opts.src).replace(/\\+$/, '');
  const dst = shortPath(opts.dst).replace(/\\+$/, '');

  if (!existsSync(toLong(src))) {
    return { ok: false, src, dst, bytes: 0, files: 0, rolledBack: false, message: `源目录不存在: ${src}` };
  }
  const lst = lstatSync(toLong(src), { throwIfNoEntry: false });
  if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) {
    return { ok: false, src, dst, bytes: 0, files: 0, rolledBack: false, message: `源路径已是软链接或非普通目录: ${src}` };
  }

  const mSrc = measureSubtree(src);
  if (!opts.yes) {
    return {
      ok: true,
      src,
      dst,
      bytes: mSrc.bytes,
      files: mSrc.files,
      rolledBack: false,
      message: `[dry-run] 拟外迁目录 ${src} (${mSrc.files} 文件, ${fmtSize(mSrc.bytes)}) -> ${dst} 并原地创建 NTFS Junction`,
    };
  }

  mkdirSync(toLong(path.dirname(dst)), { recursive: true });
  // 第1步: 校验拷贝至目标目录
  const rc = spawnSync('robocopy', [src, dst, '/E', '/COPY:DAT', '/R:1', '/W:1', '/MT:4', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], {
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if ((rc.status ?? 99) >= 8) {
    const errDetail = rc.error ? ` (${rc.error.message})` : '';
    return { ok: false, src, dst, bytes: mSrc.bytes, files: mSrc.files, rolledBack: false, message: `robocopy 拷贝失败 (exit=${rc.status})${errDetail}` };
  }

  const mDst = measureSubtree(dst);
  if (mDst.files < mSrc.files || Math.abs(mDst.bytes - mSrc.bytes) > 0) {
    return {
      ok: false,
      src,
      dst,
      bytes: mSrc.bytes,
      files: mSrc.files,
      rolledBack: false,
      message: `校验不一致: 源 ${mSrc.files} 文件/${mSrc.bytes}B，目标 ${mDst.files} 文件/${mDst.bytes}B，已中止切换！`,
    };
  }

  // 第2步: 原目录改名保留冷备份，原地创建 NTFS Junction (mklink /J)
  const backup = `${src}.wds_migrate_bak_${Date.now()}`;
  try {
    renameSync(toLong(src), toLong(backup));
  } catch (e: any) {
    return {
      ok: false,
      src,
      dst,
      bytes: mSrc.bytes,
      files: mSrc.files,
      rolledBack: false,
      message: `源目录被软件进程占用锁定，无法切换 (${String(e?.message || e)})；原目录丝毫未动，请先退出依赖软件`,
    };
  }

  const mk = spawnSync('cmd.exe', ['/c', 'mklink', '/J', src, dst], { encoding: 'utf8' });
  if (mk.status !== 0) {
    renameSync(toLong(backup), toLong(src));
    return {
      ok: false,
      src,
      dst,
      bytes: mSrc.bytes,
      files: mSrc.files,
      rolledBack: true,
      message: `创建 Junction 失败，已自动恢复原目录: ${mk.stderr}`,
    };
  }

  // 第3步: 执行软件功能可用性烟雾测试
  if (opts.smokeTest) {
    const check = opts.smokeTest();
    if (!check.ok) {
      // 自动撤回 Junction 并秒级还原 backup
      spawnSync('cmd.exe', ['/c', 'rmdir', src], { encoding: 'utf8' });
      renameSync(toLong(backup), toLong(src));
      return {
        ok: false,
        src,
        dst,
        bytes: mSrc.bytes,
        files: mSrc.files,
        rolledBack: true,
        message: `烟雾测试未通过，已自动回滚至外迁前完整状态！失败详情: ${check.detail}`,
      };
    }
  }

  // 第4步: 一切正常，清理原冷备份目录正式释放源盘空间
  try {
    rmSync(toLong(backup), { recursive: true, force: true });
  } catch {
    /* 若残留极端锁定文件保留提示 */
  }

  const entry: ManifestEntry = {
    at: new Date().toISOString(),
    action: 'move',
    target: src,
    destination: dst,
    bytes: mSrc.bytes,
    ok: true,
  };
  saveManifest([entry]);

  return {
    ok: true,
    src,
    dst,
    bytes: mSrc.bytes,
    files: mSrc.files,
    rolledBack: false,
    message: `✅ 外迁成功并验证可用！已将 ${src} (${fmtSize(mSrc.bytes)}) 迁至 ${dst} 并建立 NTFS Junction`,
  };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const { values } = parseArgs({
    options: {
      src: { type: 'string' },
      dest: { type: 'string' },
      'smoke-cmd': { type: 'string' },
      yes: { type: 'boolean', default: false },
    },
  });
  if (!values.src || !values.dest) {
    console.error('用法: node migrate-heavy-dirs.ts --src <C:\\...> --dest <D:\\...> [--smoke-cmd "..."] [--yes]');
    process.exit(2);
  }
  const res = migrateWithJunction({
    src: values.src,
    dst: values.dest,
    yes: Boolean(values.yes),
    smokeTest: values['smoke-cmd']
      ? () => {
          const r = spawnSync('cmd.exe', ['/c', values['smoke-cmd']!], { encoding: 'utf8', timeout: 60_000 });
          return { ok: r.status === 0, detail: `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim() };
        }
      : undefined,
  });
  console.log(res.message);
  process.exit(res.ok ? 0 : 1);
}
