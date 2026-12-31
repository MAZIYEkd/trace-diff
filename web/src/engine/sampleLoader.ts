import checkoutBase from '../../../samples/checkout_n1_baseline.json';
import checkoutCand from '../../../samples/checkout_n1_candidate.json';
import ciBase from '../../../samples/ci_build_baseline.json';
import ciCand from '../../../samples/ci_build_candidate.json';
import ragBase from '../../../samples/rag_pipeline_baseline.json';
import ragCand from '../../../samples/rag_pipeline_candidate.json';

import type { TraceFormat } from './types';

export interface SampleDataset {
  id: 'checkout' | 'rag' | 'ci';
  format: TraceFormat;
  baselineName: string;
  candidateName: string;
  baselineData: unknown;
  candidateData: unknown;
}

export const SAMPLE_DATASETS: SampleDataset[] = [
  {
    id: 'checkout',
    format: 'otlp',
    baselineName: 'checkout_n1_baseline',
    candidateName: 'checkout_n1_candidate',
    baselineData: checkoutBase,
    candidateData: checkoutCand,
  },
  {
    id: 'rag',
    format: 'flat',
    baselineName: 'rag_pipeline_baseline',
    candidateName: 'rag_pipeline_candidate',
    baselineData: ragBase,
    candidateData: ragCand,
  },
  {
    id: 'ci',
    format: 'chrome',
    baselineName: 'ci_build_baseline',
    candidateName: 'ci_build_candidate',
    baselineData: ciBase,
    candidateData: ciCand,
  },
];
