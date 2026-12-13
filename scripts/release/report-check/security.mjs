import { table } from './shared.mjs';

export function checkSecurity(text) {
  const problems = [];
  const tester = /^#{1,6} .*tester/im.test(text);
  if (!tester) {
    problems.push('no "Tester" section: it must say who tested');
  }
  if (!/independent person[^\n]*not done/i.test(text)) {
    problems.push(
      'the report must say that a test by an independent person is not done'
    );
  }
  const probes = table(text, 'Probes');
  if (!probes || probes.length === 0) {
    problems.push('no "Probes" table');
  } else {
    for (const probe of probes) {
      if (!probe.command?.trim() || !probe.observed?.trim()) {
        problems.push(
          `probe "${probe.probe}": needs its command and the observed answer`
        );
      }
    }
  }
  const findings = table(text, 'Findings');
  if (!findings) {
    problems.push('no "Findings" table');
  } else {
    for (const finding of findings) {
      const disposition = finding.disposition.toLowerCase();
      if (disposition !== 'fixed' && disposition !== 'accepted') {
        problems.push(
          `finding ${finding.id}: no disposition (fixed or accepted)`
        );
      } else if (disposition === 'accepted') {
        if (!finding.reason.trim()) {
          problems.push(`finding ${finding.id}: accepted, and gives no reason`);
        }
        if (!/^(yes|no|n\/a)$/i.test(finding['in the security section'])) {
          problems.push(
            `finding ${finding.id}: accepted, and does not say whether the Security section names it`
          );
        }
      }
    }
  }
  return problems;
}
