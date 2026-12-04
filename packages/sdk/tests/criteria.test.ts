import { describe, expect, it } from 'vitest';
import { CriteriaBuilder, IkedaValidationError, criteria } from '../src/index.js';

describe('CriteriaBuilder serialization (verified against crates/ikeda-core)', () => {
  it('serializes nested AND/OR filters, JSONB metadata, orderBy, and pagination in exact camelCase', () => {
    const query = criteria()
      .eq('status', 'PUBLISHED')
      .or((g) =>
        g
          .whereMetadata('channel', 'in', ['web', 'app'])
          .contains('title', 'guía'),
      )
      .isNotNull('published_at')
      .orderBy('created_at', 'desc')
      .paginate(2, 25)
      .build();

    expect(query).toEqual({
      filter: {
        and: [
          { field: 'status', operator: 'eq', value: 'PUBLISHED' },
          {
            or: [
              { field: 'metadata.channel', operator: 'in', value: ['web', 'app'] },
              { field: 'title', operator: 'contains', value: 'guía' },
            ],
          },
          { field: 'published_at', operator: 'isNotNull' },
        ],
      },
      orderBy: [{ field: 'created_at', direction: 'desc' }],
      pagination: { page: 2, limit: 25 },
    });
  });

  it('is strictly immutable when branching builders', () => {
    const base = CriteriaBuilder.create().eq('status', 'PUBLISHED');
    const branchA = base.eq('category_id', 'cat-a').page(1);
    const branchB = base.eq('category_id', 'cat-b').page(3);

    expect(base.build()).toEqual({
      filter: { and: [{ field: 'status', operator: 'eq', value: 'PUBLISHED' }] },
    });
    expect(branchA.build().pagination).toEqual({ page: 1, limit: 20 });
    expect(branchB.build().pagination).toEqual({ page: 3, limit: 20 });
  });

  it('enforces ikeda-core limits and metadata key regex', () => {
    expect(() => criteria().page(0)).toThrow(IkedaValidationError);
    expect(() => criteria().limit(101)).toThrow(IkedaValidationError);
    expect(() => criteria().whereMetadata('bad.key', 'eq', '1')).toThrow(IkedaValidationError);
    expect(() => criteria().in('id', Array.from({ length: 101 }, (_, i) => i))).toThrow(
      IkedaValidationError,
    );

    const fiveOrders = criteria()
      .orderBy('a', 'asc')
      .orderBy('b', 'asc')
      .orderBy('c', 'asc')
      .orderBy('d', 'asc')
      .orderBy('e', 'asc');
    expect(() => fiveOrders.orderBy('f', 'asc')).toThrow(IkedaValidationError);
  });
});
