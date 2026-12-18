/** 框架更新提示：离线构建不再访问网络检查新版本。 */
import { join } from 'node:path';
import { repoRoot } from '../paths.ts';
import { readTextFile } from '../core/util.ts';

export interface FrameworkReleaseStatus {
  currentVersion: string;
  update?: { version: string; url: string };
}

export async function checkFrameworkRelease(
  root = repoRoot(), _releaseUrl?: string, _signal?: AbortSignal,
): Promise<FrameworkReleaseStatus> {
  const { version } = JSON.parse(readTextFile(join(root, 'package.json'))) as { version: string };
  return { currentVersion: version };
}
