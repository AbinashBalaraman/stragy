import React from 'react';
import {Cpu} from 'lucide-react';
import {readPattern} from '../../client/patternModel';
import {chartSetup} from '../../client/chartSetup';

export function ChartModelRead({values}:{values:readonly number[]}) {
  const learned=readPattern(values), rule=chartSetup(values).label;
  const disagrees=learned&&learned!==rule;
  return <details className="pattern-read">
    <summary><Cpu size={14} aria-hidden/> Local AI: {learned??'No clear class'}{disagrees?' · check trace':''}</summary>
    <p>{disagrees?'The rule and model disagree. Review the crop or draw the intended line. ':''}A small neural network reads the traced shape, not the original pixels or timeframe. It learned from synthetic outlines only. It can miss complex charts. Matches rank by outline. The strict AI filter also checks both labels. This is not a forecast.</p>
  </details>;
}
