// The packs, the standards and the map from each check to the controls it gives evidence for.
import type { ControlTag } from './types.ts'

export const MAPPING_LABEL = 'Draft mapping, written by developers. Not a compliance assessment.'

export const packs = [
  { id: 'replay', title: 'Replay', about: 'The same request, sent again' },
  { id: 'webhooks', title: 'Webhooks', about: 'Events from a payment provider' },
  { id: 'input', title: 'Pagination and input', about: 'Bad cursors, limits and bodies' },
  { id: 'access', title: 'Access', about: 'One user against another\'s data' },
]

export const standards = [
  { id: 'hipaa', short: 'HIPAA', title: 'HIPAA Security Rule, 45 CFR', controls: [
    { id: '164.312(a)(1)', title: 'Access control' },
    { id: '164.312(c)(1)', title: 'Integrity' },
    { id: '164.312(c)(2)', title: 'Mechanism to authenticate data' },
    { id: '164.312(d)', title: 'Person or entity authentication' },
    { id: '164.312(e)(1)', title: 'Transmission security' },
  ] },
  { id: 'gdpr', short: 'GDPR', title: 'GDPR', controls: [
    { id: 'Art. 5(1)(d)', title: 'Accuracy' },
    { id: 'Art. 5(1)(f)', title: 'Integrity and confidentiality' },
    { id: 'Art. 25', title: 'Data protection by design and by default' },
    { id: 'Art. 32', title: 'Security of processing' },
  ] },
  { id: 'pci', short: 'PCI DSS', title: 'PCI DSS 4.0', controls: [
    { id: '6.2.4', title: 'Software is protected from common attacks' },
    { id: '7.2', title: 'Access to data is defined and assigned' },
    { id: '8.3', title: 'Strong authentication for users' },
  ] },
  { id: 'soc2', short: 'SOC 2', title: 'SOC 2 trust services criteria', controls: [
    { id: 'CC6.1', title: 'Logical access security' },
    { id: 'CC6.6', title: 'Protection against threats from outside the system' },
    { id: 'CC6.7', title: 'Transmission and movement of information' },
    { id: 'PI1', title: 'Processing integrity' },
    { id: 'A1', title: 'Availability' },
  ] },
  { id: 'owasp', short: 'OWASP API', title: 'OWASP API Security Top 10, 2023', controls: [
    { id: 'API1', title: 'Broken object level authorization' },
    { id: 'API2', title: 'Broken authentication' },
    { id: 'API3', title: 'Broken object property level authorization' },
    { id: 'API4', title: 'Unrestricted resource consumption' },
    { id: 'API8', title: 'Security misconfiguration' },
    { id: 'API10', title: 'Unsafe consumption of APIs' },
  ] },
]

// The draft mapping from checks to controls, for the 31 checks of version 0.1.
// Nobody has verified these citations against the source texts yet.
const mapping: { checks: string[]; controls: Record<string, string[]> }[] = [
  { checks: ['no-credentials', 'garbage-token'],
    controls: { hipaa: ['164.312(d)'], gdpr: ['Art. 32'], pci: ['8.3'], soc2: ['CC6.1'], owasp: ['API2'] } },
  { checks: ['cross-user-read', 'cross-user-update', 'cross-user-delete', 'cross-user-list', 'cursor-cross-user', 'key-cross-user'],
    controls: { hipaa: ['164.312(a)(1)'], gdpr: ['Art. 5(1)(f)', 'Art. 32'], pci: ['7.2'], soc2: ['CC6.1'], owasp: ['API1'] } },
  { checks: ['protected-fields'],
    controls: { hipaa: ['164.312(c)(1)'], gdpr: ['Art. 25'], pci: ['6.2.4'], soc2: ['CC6.1'], owasp: ['API3'] } },
  { checks: ['error-leak'],
    controls: { hipaa: ['164.312(e)(1)'], gdpr: ['Art. 5(1)(f)'], pci: ['6.2.4'], soc2: ['CC6.7'], owasp: ['API8'] } },
  { checks: ['duplicate-submit', 'retry-later', 'key-reuse', 'key-cross-user', 'key-cross-route', 'keyless-duplicate',
    'abandoned-retry', 'retry-in-flight', 'webhook-redelivery', 'webhook-burst'],
    controls: { hipaa: ['164.312(c)(1)'], gdpr: ['Art. 5(1)(d)'], soc2: ['PI1'] } },
  { checks: ['webhook-bad-signature', 'webhook-no-signature', 'webhook-stale-timestamp', 'webhook-tampered-body'],
    controls: { hipaa: ['164.312(c)(2)'], gdpr: ['Art. 32'], soc2: ['CC6.6'], owasp: ['API10'] } },
  { checks: ['limit-huge', 'body-too-large'],
    controls: { soc2: ['A1'], owasp: ['API4'] } },
]

export const needsPerson = [
  'Encryption of stored data',
  'Backups and restore',
  'Key management',
  'Log retention',
  'Staff access to the database',
  'Vendor contracts, such as a HIPAA business associate agreement',
  'Breach notification',
  'Data retention schedules',
]

export function controlsOf(name: string): ControlTag[] {
  const tags: ControlTag[] = []
  for (const group of mapping) {
    if (!group.checks.includes(name)) continue
    for (const [standard, ids] of Object.entries(group.controls)) {
      for (const id of ids) {
        if (!tags.some(t => t.standard === standard && t.id === id)) tags.push({ standard, id })
      }
    }
  }
  return tags
}
