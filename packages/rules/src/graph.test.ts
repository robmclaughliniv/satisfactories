import { describe, expect, it } from 'vitest';
import { classifyBuildable } from './graph';

describe('classifyBuildable', () => {
  it('treats pipes, junctions and pumps as logistics', () => {
    for (const class_short of ['Build_Pipeline_C', 'Build_PipelineJunction_Cross_C', 'Build_PipelinePumpMk2_C']) {
      expect(classifyBuildable({ category: 'other', class_short }).kind).toBe('logistics');
    }
  });

  it('keeps pipeline flow indicators out of logistics, as the importer does', () => {
    expect(classifyBuildable({ category: 'other', class_short: 'Build_PipelineFlowIndicator_C' })).toEqual({
      kind: 'endpoint',
      endpointKind: 'other',
    });
  });
});
