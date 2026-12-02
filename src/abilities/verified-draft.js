// Callbacks belong to the host. The verifier runs locally after each draft, and
// only an explicit failed check can trigger the single optional repair.
export async function verifyDraft({ draft, prepare, check, repair }) {
  const receipts = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (prepare) draft = await prepare(draft);
    const receipt = await check(draft);
    if (typeof receipt?.pass !== 'boolean') throw new Error('draft check must return a boolean pass');
    receipts.push(receipt);
    if (receipt.pass || attempt === 1 || !repair) return { draft, accepted: receipt.pass, receipts };
    draft = await repair({ draft, receipt });
  }
}
