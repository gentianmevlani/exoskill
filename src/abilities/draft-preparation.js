// Strip one complete Markdown wrapper only when its entire body is valid JSON.
export function unwrapJsonFence(draft) {
  if (typeof draft !== 'string') return draft;
  const match = draft.trim().match(/^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*(`{3,}|~{3,})[ \t]*$/i);
  if (!match || match[3][0] !== match[1][0] || match[3].length < match[1].length) return draft;
  try { JSON.parse(match[2]); } catch { return draft; }
  return match[2];
}

function countsFromTap(source) {
  const log = source.trimEnd();
  const footer = log.match(/^1\.\.(\d+)\r?\n# tests (\d+)\r?\n# suites \d+\r?\n# pass (\d+)\r?\n# fail (\d+)\r?\n# cancelled (\d+)\r?\n# skipped (\d+)\r?\n# todo (\d+)\r?\n# duration_ms \d+(?:\.\d+)?$/m);
  if (!footer || footer.index + footer[0].length !== log.length) throw new Error('missing final Node TAP summary');
  const [plan, tests, passed, failed, cancelled, skipped, todo] = footer.slice(1).map(Number);
  if (![plan, tests, passed, failed, cancelled, skipped, todo].every(Number.isSafeInteger) ||
      plan > tests || passed + failed + cancelled + skipped + todo !== tests) {
    throw new Error('inconsistent or unsafe TAP counts');
  }
  return { tests, passed, failed, skipped };
}

export function countLogEvidence({ passingTap, browserTap, packageInventory }) {
  const passing = countsFromTap(passingTap);
  const browser = countsFromTap(browserTap);
  const inventory = JSON.parse(packageInventory);
  if (!Array.isArray(inventory)) throw new Error('package inventory must be a JSON array');
  let packedJavaScriptFiles = 0;
  let totalPackedFileBytes = 0;
  for (const item of inventory) {
    if (typeof item?.path !== 'string' || !Number.isSafeInteger(item.size) || item.size < 0) {
      throw new Error('package inventory row must have a path and a nonnegative integer size');
    }
    if (item.path.endsWith('.js')) packedJavaScriptFiles++;
    totalPackedFileBytes += item.size;
  }
  if (!Number.isSafeInteger(totalPackedFileBytes)) throw new Error('package byte count exceeds safe integer range');
  return {
    fullSuiteTests: passing.tests, fullSuitePassed: passing.passed, fullSuiteSkipped: passing.skipped,
    browserSuiteTests: browser.tests, browserSuiteFailed: browser.failed,
    packedFiles: inventory.length, packedJavaScriptFiles, totalPackedFileBytes,
  };
}
