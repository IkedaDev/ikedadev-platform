import { IkedaValidationError } from './errors.js';
import type {
  Criteria,
  FilterCondition,
  FilterGroup,
  FilterOperator,
  FilterRule,
  OrderBy,
  OrderDirection,
  Pagination,
} from './types/core.js';

/** Limits mirrored from `crates/ikeda-core/src/criteria/`. */
export const CRITERIA_LIMITS = {
  MAX_FILTER_DEPTH: 10,
  MAX_TOTAL_CONDITIONS: 50,
  MAX_IN_VALUES: 100,
  MAX_ORDER_BY_FIELDS: 5,
  MAX_METADATA_KEY_LEN: 64,
  MIN_LIMIT: 1,
  MAX_LIMIT: 100,
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
} as const;

const METADATA_KEY_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

function assertNonEmptyField(field: string): string {
  const trimmed = field.trim();
  if (trimmed.length === 0) {
    throw new IkedaValidationError('Criteria field name cannot be empty', { field: 'field' });
  }
  return trimmed;
}

function validateCondition(condition: FilterCondition): FilterCondition {
  const field = assertNonEmptyField(condition.field);
  const { operator, value } = condition;

  if (operator === 'isNull' || operator === 'isNotNull') {
    return { field, operator };
  }

  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(value)) {
      throw new IkedaValidationError(
        `Criteria operator '${operator}' requires an array value`,
        { field },
      );
    }
    if (value.length > CRITERIA_LIMITS.MAX_IN_VALUES) {
      throw new IkedaValidationError(
        `Criteria operator '${operator}' supports at most ${CRITERIA_LIMITS.MAX_IN_VALUES} values`,
        { field },
      );
    }
    return { field, operator, value: [...value] };
  }

  if (value === undefined) {
    throw new IkedaValidationError(
      `Criteria operator '${operator}' requires a value`,
      { field },
    );
  }

  return { field, operator, value };
}

function validateFilterTree(group: FilterGroup, depth = 1): number {
  if (depth > CRITERIA_LIMITS.MAX_FILTER_DEPTH) {
    throw new IkedaValidationError(
      `Criteria filter exceeds maximum nesting depth of ${CRITERIA_LIMITS.MAX_FILTER_DEPTH}`,
      { field: 'filter' },
    );
  }

  const rules = 'and' in group ? group.and : group.or;
  let total = 0;

  for (const rule of rules) {
    if ('and' in rule || 'or' in rule) {
      total += validateFilterTree(rule, depth + 1);
    } else {
      total += 1;
    }
  }

  if (total > CRITERIA_LIMITS.MAX_TOTAL_CONDITIONS) {
    throw new IkedaValidationError(
      `Criteria filter exceeds maximum of ${CRITERIA_LIMITS.MAX_TOTAL_CONDITIONS} conditions`,
      { field: 'filter' },
    );
  }

  return total;
}

/**
 * Immutable sub-builder for constructing nested `and` / `or` filter groups.
 */
export class FilterGroupBuilder {
  private readonly logic: 'and' | 'or';
  private readonly rules: readonly FilterRule[];

  constructor(logic: 'and' | 'or' = 'and', rules: readonly FilterRule[] = []) {
    this.logic = logic;
    this.rules = rules;
  }

  public where(field: string, operator: FilterOperator, value?: unknown): FilterGroupBuilder {
    const condition = validateCondition({ field, operator, value });
    return new FilterGroupBuilder(this.logic, [...this.rules, condition]);
  }

  public eq(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'eq', value);
  }

  public neq(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'neq', value);
  }

  public gt(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'gt', value);
  }

  public gte(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'gte', value);
  }

  public lt(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'lt', value);
  }

  public lte(field: string, value: unknown): FilterGroupBuilder {
    return this.where(field, 'lte', value);
  }

  public contains(field: string, value: string): FilterGroupBuilder {
    return this.where(field, 'contains', value);
  }

  public startsWith(field: string, value: string): FilterGroupBuilder {
    return this.where(field, 'startsWith', value);
  }

  public endsWith(field: string, value: string): FilterGroupBuilder {
    return this.where(field, 'endsWith', value);
  }

  public in(field: string, values: readonly unknown[]): FilterGroupBuilder {
    return this.where(field, 'in', values);
  }

  public notIn(field: string, values: readonly unknown[]): FilterGroupBuilder {
    return this.where(field, 'notIn', values);
  }

  public isNull(field: string): FilterGroupBuilder {
    return this.where(field, 'isNull');
  }

  public isNotNull(field: string): FilterGroupBuilder {
    return this.where(field, 'isNotNull');
  }

  /**
   * Filters a 1-level JSONB metadata key (`metadata.<key>`).
   */
  public whereMetadata(key: string, operator: FilterOperator, value?: unknown): FilterGroupBuilder {
    if (!METADATA_KEY_REGEX.test(key)) {
      throw new IkedaValidationError(
        `Invalid metadata key '${key}': must match /^[a-zA-Z0-9_-]{1,64}$/`,
        { field: 'metadata' },
      );
    }
    return this.where(`metadata.${key}`, operator, value);
  }

  public and(build: (group: FilterGroupBuilder) => FilterGroupBuilder): FilterGroupBuilder {
    const nested = build(new FilterGroupBuilder('and')).toFilterGroup();
    if (!nested) return this;
    return new FilterGroupBuilder(this.logic, [...this.rules, nested]);
  }

  public or(build: (group: FilterGroupBuilder) => FilterGroupBuilder): FilterGroupBuilder {
    const nested = build(new FilterGroupBuilder('or')).toFilterGroup();
    if (!nested) return this;
    return new FilterGroupBuilder(this.logic, [...this.rules, nested]);
  }

  public toFilterGroup(): FilterGroup | undefined {
    if (this.rules.length === 0) return undefined;
    return this.logic === 'and'
      ? { and: [...this.rules] }
      : { or: [...this.rules] };
  }
}

interface CriteriaBuilderState {
  readonly group: FilterGroupBuilder;
  readonly orderBy: readonly OrderBy[];
  readonly pagination?: Pagination;
}

/**
 * Immutable fluent builder for IkedaDev `Criteria` queries.
 *
 * Serializes identically to `crates/ikeda-core/src/criteria/filter.rs` (`camelCase`).
 */
export class CriteriaBuilder {
  private readonly state: CriteriaBuilderState;

  constructor(state?: Partial<CriteriaBuilderState>) {
    this.state = {
      group: state?.group ?? new FilterGroupBuilder('and'),
      orderBy: state?.orderBy ?? [],
      pagination: state?.pagination,
    };
  }

  public static create(): CriteriaBuilder {
    return new CriteriaBuilder();
  }

  public where(field: string, operator: FilterOperator, value?: unknown): CriteriaBuilder {
    return new CriteriaBuilder({
      ...this.state,
      group: this.state.group.where(field, operator, value),
    });
  }

  public eq(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'eq', value);
  }

  public neq(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'neq', value);
  }

  public gt(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'gt', value);
  }

  public gte(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'gte', value);
  }

  public lt(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'lt', value);
  }

  public lte(field: string, value: unknown): CriteriaBuilder {
    return this.where(field, 'lte', value);
  }

  public contains(field: string, value: string): CriteriaBuilder {
    return this.where(field, 'contains', value);
  }

  public startsWith(field: string, value: string): CriteriaBuilder {
    return this.where(field, 'startsWith', value);
  }

  public endsWith(field: string, value: string): CriteriaBuilder {
    return this.where(field, 'endsWith', value);
  }

  public in(field: string, values: readonly unknown[]): CriteriaBuilder {
    return this.where(field, 'in', values);
  }

  public notIn(field: string, values: readonly unknown[]): CriteriaBuilder {
    return this.where(field, 'notIn', values);
  }

  public isNull(field: string): CriteriaBuilder {
    return this.where(field, 'isNull');
  }

  public isNotNull(field: string): CriteriaBuilder {
    return this.where(field, 'isNotNull');
  }

  public whereMetadata(key: string, operator: FilterOperator, value?: unknown): CriteriaBuilder {
    return new CriteriaBuilder({
      ...this.state,
      group: this.state.group.whereMetadata(key, operator, value),
    });
  }

  public and(build: (group: FilterGroupBuilder) => FilterGroupBuilder): CriteriaBuilder {
    return new CriteriaBuilder({
      ...this.state,
      group: this.state.group.and(build),
    });
  }

  public or(build: (group: FilterGroupBuilder) => FilterGroupBuilder): CriteriaBuilder {
    return new CriteriaBuilder({
      ...this.state,
      group: this.state.group.or(build),
    });
  }

  public orderBy(field: string, direction: OrderDirection = 'asc'): CriteriaBuilder {
    const cleanField = assertNonEmptyField(field);
    if (this.state.orderBy.length >= CRITERIA_LIMITS.MAX_ORDER_BY_FIELDS) {
      throw new IkedaValidationError(
        `Criteria supports at most ${CRITERIA_LIMITS.MAX_ORDER_BY_FIELDS} orderBy directives`,
        { field: 'orderBy' },
      );
    }
    return new CriteriaBuilder({
      ...this.state,
      orderBy: [...this.state.orderBy, { field: cleanField, direction }],
    });
  }

  public page(page: number): CriteriaBuilder {
    if (!Number.isInteger(page) || page < 1) {
      throw new IkedaValidationError('Criteria page must be an integer >= 1', { field: 'page' });
    }
    const currentLimit = this.state.pagination?.limit ?? CRITERIA_LIMITS.DEFAULT_LIMIT;
    return new CriteriaBuilder({
      ...this.state,
      pagination: { page, limit: currentLimit },
    });
  }

  public limit(limit: number): CriteriaBuilder {
    if (
      !Number.isInteger(limit) ||
      limit < CRITERIA_LIMITS.MIN_LIMIT ||
      limit > CRITERIA_LIMITS.MAX_LIMIT
    ) {
      throw new IkedaValidationError(
        `Criteria limit must be an integer between ${CRITERIA_LIMITS.MIN_LIMIT} and ${CRITERIA_LIMITS.MAX_LIMIT}`,
        { field: 'limit' },
      );
    }
    const currentPage = this.state.pagination?.page ?? CRITERIA_LIMITS.DEFAULT_PAGE;
    return new CriteriaBuilder({
      ...this.state,
      pagination: { page: currentPage, limit },
    });
  }

  public paginate(page: number, limit: number): CriteriaBuilder {
    return this.page(page).limit(limit);
  }

  public build(): Criteria {
    const result: Criteria = {};
    const filter = this.state.group.toFilterGroup();
    if (filter) {
      validateFilterTree(filter);
      result.filter = filter;
    }
    if (this.state.orderBy.length > 0) {
      result.orderBy = [...this.state.orderBy];
    }
    if (this.state.pagination) {
      result.pagination = { ...this.state.pagination };
    }
    return result;
  }
}

/**
 * Convenience factory for starting a new immutable `CriteriaBuilder`.
 */
export function criteria(): CriteriaBuilder {
  return new CriteriaBuilder();
}

/**
 * Normalizes either a `CriteriaBuilder` or a plain `Criteria` object into a plain `Criteria` payload.
 */
export function resolveCriteria(input?: Criteria | CriteriaBuilder): Criteria {
  if (!input) return {};
  if (input instanceof CriteriaBuilder) {
    return input.build();
  }
  return input;
}
