import { getBlock, type BlockDefinition, type BlockInterface, type BlockMaturity } from './blocks.js';
import { normalizeSpec, type WishSpec } from './spec.js';

export type ValidationDiagnostic = {
  code: string;
  message: string;
  block?: string;
  net?: string;
};

export type ValidationOptions = {
  requireReviewed?: boolean;
};

export type DesignValidation = {
  valid: boolean;
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
};

export type DesignValidationReport = DesignValidation & { spec?: WishSpec };

const REVIEWED_STATUSES = new Set<BlockMaturity>(['reviewed', 'eda-verified', 'hardware-tested']);

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function interfaceLabel(item: BlockInterface) {
  return `${item.kind} ${item.net}${item.voltage === undefined ? '' : ` (${item.voltage} V)`}`;
}

/** Check block dependencies, instance limits and review status before compilation. */
export function validateBlockComposition(spec: WishSpec, options: ValidationOptions = {}): DesignValidation {
  const errors: ValidationDiagnostic[] = [];
  const warnings: ValidationDiagnostic[] = [];
  const definitions = new Map<string, BlockDefinition>();
  const counts = new Map<string, number>();
  const idsByType = new Map<string, string[]>();

  for (const block of spec.blocks) {
    let def: BlockDefinition;
    try {
      def = getBlock(block.type);
    } catch (error) {
      errors.push({ code: 'UNSUPPORTED_BLOCK', block: block.id, message: errorMessage(error) });
      continue;
    }
    definitions.set(block.id, def);
    counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
    const ids = idsByType.get(block.type) ?? [];
    ids.push(block.id);
    idsByType.set(block.type, ids);

    if (def.review.status === 'experimental') {
      const limitations = def.review.limitations.length ? `：${def.review.limitations.join(' ')}` : '';
      warnings.push({
        code: 'BLOCK_EXPERIMENTAL',
        block: block.id,
        message: `block ${block.id} (${block.type}) is experimental${limitations}`,
      });
    }
    if (options.requireReviewed && !REVIEWED_STATUSES.has(def.review.status)) {
      errors.push({
        code: 'BLOCK_NOT_REVIEWED',
        block: block.id,
        message: `block ${block.id} (${block.type}) is not reviewed (status: ${def.review.status})`,
      });
    }
  }

  for (const [type, count] of counts) {
    const def = getBlock(type);
    const max = def.constraints.maxInstances;
    if (max !== undefined && count > max) {
      const ids = idsByType.get(type) ?? [];
      errors.push({
        code: 'BLOCK_LIMIT_EXCEEDED',
        block: ids[0],
        message: `block type ${type} allows at most ${max} instance(s), found ${count}: ${ids.join(', ')}`,
      });
    }
  }

  const providers = new Map<string, { block: string; iface: BlockInterface }[]>();
  for (const [block, def] of definitions) {
    for (const iface of def.interfaces.provides) {
      const list = providers.get(iface.net) ?? [];
      list.push({ block, iface });
      providers.set(iface.net, list);
    }
  }

  for (const [net, list] of providers) {
    if (list.length <= 1) continue;
    const ids = [...new Set(list.map(item => item.block))];
    errors.push({
      code: 'INTERFACE_PROVIDER_CONFLICT',
      net,
      message: `net ${net} has multiple declared providers: ${ids.join(', ')}`,
    });
  }

  for (const [block, def] of definitions) {
    for (const requirement of def.interfaces.requires) {
      const candidates = (providers.get(requirement.net) ?? []).filter(item => item.block !== block);
      const sameKind = candidates.filter(item => item.iface.kind === requirement.kind);
      const compatible = sameKind.filter(item =>
        requirement.voltage === undefined || item.iface.voltage === requirement.voltage);
      if (compatible.length) continue;
      if (sameKind.length) {
        const offered = sameKind.map(item => interfaceLabel(item.iface)).join(', ');
        errors.push({
          code: 'INTERFACE_VOLTAGE_MISMATCH',
          block,
          net: requirement.net,
          message: `block ${block} (${spec.blocks.find(item => item.id === block)?.type}) requires ${interfaceLabel(requirement)}, but providers offer ${offered}`,
        });
      } else {
        errors.push({
          code: 'INTERFACE_REQUIRED_MISSING',
          block,
          net: requirement.net,
          message: `block ${block} (${spec.blocks.find(item => item.id === block)?.type}) requires ${interfaceLabel(requirement)}, but no block provides it`,
        });
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/** Validate structure, block composition and parameter types without layout or EDA work. */
export function validateDesign(input: unknown, options: ValidationOptions = {}): DesignValidationReport {
  let spec: WishSpec;
  try {
    spec = normalizeSpec(input);
  } catch (error) {
    return {
      valid: false,
      errors: [{ code: 'SPEC_INVALID', message: errorMessage(error) }],
      warnings: [],
    };
  }

  const composition = validateBlockComposition(spec, options);
  const errors = [...composition.errors];
  const warnings = [...composition.warnings];

  for (const block of spec.blocks) {
    let def: BlockDefinition;
    try {
      def = getBlock(block.type);
    } catch {
      continue;
    }
    const unknownKeys = Object.keys(block.params).filter(key => !Object.hasOwn(def.params, key));
    if (unknownKeys.length) {
      for (const key of unknownKeys) {
        errors.push({
          code: 'UNKNOWN_PARAMETER',
          block: block.id,
          message: `unknown parameter: ${block.id}.${key}`,
        });
      }
      continue;
    }
    try {
      def.build({ ...def.params, ...block.params });
    } catch (error) {
      errors.push({
        code: 'INVALID_PARAMETER',
        block: block.id,
        message: `block ${block.id} (${block.type}) has invalid parameters: ${errorMessage(error)}`,
      });
    }
  }

  return { valid: errors.length === 0, errors, warnings, spec };
}
