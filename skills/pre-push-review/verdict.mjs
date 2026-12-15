// Returns on a pass. A readable verdict other than Yes throws with `rejected: true`.
export function passing(report) {
  const lines = report.split('\n').filter(line => /^[\s>*_#`-]*Ready to merge\b/i.test(line));
  const verdict = lines.length === 1 && /^\s*\**Ready to merge[?:]?\**\s*:?[ \t]*(Yes|No|With fixes)\**[. \t]*$/i.exec(lines[0]);
  if (!verdict) throw new Error('Unreadable independent review verdict:\n' + report);
  if (verdict[1].toLowerCase() !== 'yes')
    throw Object.assign(new Error('Review requires attention:\n' + report), { rejected: true });
}
