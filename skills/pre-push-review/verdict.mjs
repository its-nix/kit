// Returns on a pass. Only a Critical issue blocks: No, or a Critical section that lists an issue, throws with
// `rejected: true`. With fixes passes when its Critical section says None, so Important findings become follow-ups.
export function passing(report) {
  const lines = report.split('\n').filter(line => /^[\s>*_#`-]*Ready to merge\b/i.test(line));
  const verdict = lines.length === 1 && /^\s*\**Ready to merge[?:]?\**\s*:?[ \t]*(Yes|No|With fixes)\**[. \t]*$/i.exec(lines[0]);
  if (!verdict) throw new Error('Unreadable independent review verdict:\n' + report);
  const section = /^#+[ \t]*Critical\b[^\n]*\n([\s\S]*?)(?=^#+[ \t]|(?![\s\S]))/im.exec(report);
  const critical = section && !/^[*_\s]*None\b/i.test(section[1].trim());
  const answer = verdict[1].toLowerCase();
  if (answer === 'no' || critical || (answer === 'with fixes' && !section))
    throw Object.assign(new Error('Review requires attention:\n' + report), { rejected: true });
}
