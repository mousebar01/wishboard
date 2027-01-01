import { isRecord } from './util.js';

export const REFERENCE_VERSION = '0.1';

export type ReferenceSource = {
  id: string;
  publisher: string;
  title: string;
  url: string;
  accessed: string;
  revision?: string;
};

export type ReferenceFact = {
  id: string;
  text: string;
  source: string;
  locator: string;
};

export type ReferenceComponent = {
  ref: string;
  type: string;
  pins: Record<string, string>;
  value?: string;
  package?: string;
};

export type ReferenceReview = {
  reviewer: string;
  reviewedAt: string;
  notes?: string;
};

export type ReferenceRecord = {
  schemaVersion: typeof REFERENCE_VERSION;
  id: string;
  title: string;
  blockType?: string;
  status: 'extracted' | 'checked' | 'reviewed';
  sources: ReferenceSource[];
  facts: ReferenceFact[];
  components?: ReferenceComponent[];
  nets?: Record<string, string[]>;
  limitations: string[];
  uncertainties: string[];
  review?: ReferenceReview;
};

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: 'REFERENCE_INVALID' });
}

function keys(value: Record<string, unknown>, allowed: string[], required: string[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`unexpected reference field: ${key}`);
  for (const key of required) if (!Object.hasOwn(value, key)) fail(`missing reference field: ${key}`);
}

function text(value: unknown, field: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${field} must be a non-empty string`);
  const out = value.trim();
  if (pattern && !pattern.test(out)) fail(`${field} has an invalid format`);
  return out;
}

function optionalText(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : text(value, field);
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  return value.map((item, i) => text(item, `${field}[${i}]`));
}

function uniqueId(value: string, seen: Set<string>, field: string) {
  if (seen.has(value)) fail(`duplicate ${field}: ${value}`);
  seen.add(value);
}

/** Validate an extracted reference record before human review or block promotion. */
export function parseReferenceRecord(raw: unknown): ReferenceRecord {
  if (!isRecord(raw)) fail('reference record must be a JSON object');
  keys(raw, ['schemaVersion', 'id', 'title', 'blockType', 'status', 'sources', 'facts', 'components', 'nets', 'limitations', 'uncertainties', 'review'],
    ['schemaVersion', 'id', 'title', 'status', 'sources', 'facts', 'limitations', 'uncertainties']);
  if (raw.schemaVersion !== REFERENCE_VERSION) fail('unsupported reference schemaVersion');
  if (raw.status !== 'extracted' && raw.status !== 'checked' && raw.status !== 'reviewed') fail('status must be extracted, checked or reviewed');

  const sources: ReferenceSource[] = [];
  if (!Array.isArray(raw.sources) || !raw.sources.length) fail('sources must be a non-empty array');
  const sourceIds = new Set<string>();
  for (const [i, item] of raw.sources.entries()) {
    if (!isRecord(item)) fail(`sources[${i}] must be an object`);
    keys(item, ['id', 'publisher', 'title', 'url', 'accessed', 'revision'], ['id', 'publisher', 'title', 'url', 'accessed']);
    const id = text(item.id, `sources[${i}].id`);
    uniqueId(id, sourceIds, 'source id');
    const source: ReferenceSource = {
      id,
      publisher: text(item.publisher, `sources[${i}].publisher`),
      title: text(item.title, `sources[${i}].title`),
      url: text(item.url, `sources[${i}].url`, /^https?:\/\//),
      accessed: text(item.accessed, `sources[${i}].accessed`, /^\d{4}-\d{2}-\d{2}$/),
    };
    const revision = optionalText(item.revision, `sources[${i}].revision`);
    if (revision !== undefined) source.revision = revision;
    sources.push(source);
  }

  const facts: ReferenceFact[] = [];
  if (!Array.isArray(raw.facts) || !raw.facts.length) fail('facts must be a non-empty array');
  const factIds = new Set<string>();
  for (const [i, item] of raw.facts.entries()) {
    if (!isRecord(item)) fail(`facts[${i}] must be an object`);
    keys(item, ['id', 'text', 'source', 'locator'], ['id', 'text', 'source', 'locator']);
    const id = text(item.id, `facts[${i}].id`);
    uniqueId(id, factIds, 'fact id');
    const source = text(item.source, `facts[${i}].source`);
    if (!sourceIds.has(source)) fail(`facts[${i}] references unknown source: ${source}`);
    facts.push({ id, text: text(item.text, `facts[${i}].text`), source, locator: text(item.locator, `facts[${i}].locator`) });
  }

  const hasComponents = raw.components !== undefined;
  const hasNets = raw.nets !== undefined;
  if (hasComponents !== hasNets) fail('components and nets must be provided together');
  let components: ReferenceComponent[] | undefined;
  let nets: Record<string, string[]> | undefined;
  if (hasComponents && hasNets) {
    if (!Array.isArray(raw.components) || !raw.components.length) fail('components must be a non-empty array');
    if (!isRecord(raw.nets)) fail('nets must be an object');
    components = [];
    const refs = new Map<string, Set<string>>();
    for (const [i, item] of raw.components.entries()) {
      if (!isRecord(item)) fail(`components[${i}] must be an object`);
      keys(item, ['ref', 'type', 'value', 'package', 'pins'], ['ref', 'type', 'pins']);
      const ref = text(item.ref, `components[${i}].ref`);
      if (refs.has(ref)) fail(`duplicate component ref: ${ref}`);
      if (!isRecord(item.pins) || !Object.keys(item.pins).length) fail(`components[${i}].pins must be a non-empty object`);
      const pins: Record<string, string> = {};
      const pinSet = new Set<string>();
      for (const [pin, net] of Object.entries(item.pins)) {
        const p = text(pin, `components[${i}].pins key`);
        if (pinSet.has(p)) fail(`duplicate pin ${ref}.${p}`);
        pinSet.add(p);
        pins[p] = text(net, `components[${i}].pins.${p}`);
      }
      refs.set(ref, pinSet);
      const component: ReferenceComponent = { ref, type: text(item.type, `components[${i}].type`), pins };
      const value = optionalText(item.value, `components[${i}].value`);
      const pkg = optionalText(item.package, `components[${i}].package`);
      if (value !== undefined) component.value = value;
      if (pkg !== undefined) component.package = pkg;
      components.push(component);
    }
    nets = {};
    const seenNodes = new Set<string>();
    for (const [rawName, rawNodes] of Object.entries(raw.nets)) {
      const name = text(rawName, 'net name');
      if (Object.hasOwn(nets, name)) fail(`duplicate net: ${name}`);
      if (!Array.isArray(rawNodes) || !rawNodes.length) fail(`net ${name} must be a non-empty array`);
      const nodes: string[] = [];
      const localNodes = new Set<string>();
      for (const [i, rawNode] of rawNodes.entries()) {
        const node = text(rawNode, `nets.${name}[${i}]`);
        const match = /^([^.]+)\.([^.]+)$/.exec(node);
        if (!match) fail(`invalid net node: ${node}`);
        const [, ref, pin] = match;
        if (!refs.has(ref)) fail(`net ${name} references unknown component: ${ref}`);
        if (!refs.get(ref)!.has(pin)) fail(`net ${name} references unknown pin: ${ref}.${pin}`);
        if (localNodes.has(node) || seenNodes.has(node)) fail(`pin appears in more than one net: ${ref}.${pin}`);
        localNodes.add(node);
        seenNodes.add(node);
        nodes.push(node);
      }
      nets[name] = nodes;
    }
    for (const component of components) {
      for (const [pin, net] of Object.entries(component.pins)) {
        const node = `${component.ref}.${pin}`;
        if (net === 'NC') {
          if (seenNodes.has(node)) fail(`NC pin appears in a net: ${node}`);
          continue;
        }
        if (!Object.hasOwn(nets, net)) fail(`component ${component.ref}.${pin} references unknown net: ${net}`);
        const nodeNet = Object.entries(nets).find(([, nodes]) => nodes.includes(node))?.[0];
        if (nodeNet !== net) fail(`component ${node} says ${net} but netlist says ${nodeNet ?? 'none'}`);
      }
    }
  }

  const limitations = stringList(raw.limitations, 'limitations');
  const uncertainties = stringList(raw.uncertainties, 'uncertainties');
  const record: ReferenceRecord = {
    schemaVersion: REFERENCE_VERSION,
    id: text(raw.id, 'id', /^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
    title: text(raw.title, 'title'),
    status: raw.status,
    sources,
    facts,
    ...(hasComponents && hasNets ? { components, nets } : {}),
    limitations,
    uncertainties,
  };
  const blockType = optionalText(raw.blockType, 'blockType');
  if (blockType !== undefined) record.blockType = blockType;

  if (raw.review !== undefined) {
    if (!isRecord(raw.review)) fail('review must be an object');
    keys(raw.review, ['reviewer', 'reviewedAt', 'notes'], ['reviewer', 'reviewedAt']);
    if (raw.status !== 'reviewed') fail('only reviewed records may carry review details');
    const review: ReferenceReview = {
      reviewer: text(raw.review.reviewer, 'review.reviewer'),
      reviewedAt: text(raw.review.reviewedAt, 'review.reviewedAt', /^\d{4}-\d{2}-\d{2}$/),
    };
    const notes = optionalText(raw.review.notes, 'review.notes');
    if (notes !== undefined) review.notes = notes;
    record.review = review;
  }
  if (record.status === 'checked' && (!record.components || !record.nets)) {
    fail('checked record requires components and nets');
  }
  if (record.status === 'reviewed') {
    if (!record.review) fail('reviewed record requires reviewer and date');
    if (record.uncertainties.length) fail('reviewed record cannot have unresolved uncertainties');
  }
  return record;
}
