import {describe,expect,it} from 'vitest';
import {comparisonDraftRequest} from '../../client/visitorComparison';

describe('comparison strategy handoff',()=>{
  it('recognizes exact sources but only requests a draft',()=>{
    expect(comparisonDraftRequest('Prepare a draft from comparison run ab12-cd34')).toEqual({runId:'ab12-cd34'});
    expect(comparisonDraftRequest('Copy comparison run ab12-cd34 to Builder')).toEqual({runId:'ab12-cd34'});
    expect(comparisonDraftRequest('Show comparison drawdown chart')).toBeNull();
  });
  it.each(['Do not copy comparison run abc to Builder','Apply comparison run 2 to Builder',
    'Prepare a draft from comparison run abc if possible','Prepare a draft from comparison run ab and run'])('does not stage %s',command=>{
    expect(comparisonDraftRequest(command)).toHaveProperty('clarify');
  });
});
