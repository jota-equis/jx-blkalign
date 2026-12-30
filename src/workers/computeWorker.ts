/// <reference lib="webworker" />

import {
  BENCHMARK_PRESETS,
  simulateBenchmark,
  type BenchmarkPreset,
  type BenchmarkSimulationResult,
} from '../lib/benchmarkEngine';
import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';

export type ComputeWorkerRequest =
  | {
      id: number;
      type: 'SIMULATE_BENCHMARK';
      payload: {
        preset: BenchmarkPreset;
        config: OptimizerConfig;
        profile: SsdHardwareProfile;
        calc: GeometryCalculationResult;
        alignedToMasterA: boolean;
      };
    }
  | {
      id: number;
      type: 'SIMULATE_ALL_BENCHMARKS';
      payload: {
        config: OptimizerConfig;
        profile: SsdHardwareProfile;
        calc: GeometryCalculationResult;
        alignedToMasterA: boolean;
      };
    };

export type ComputeWorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'SIMULATE_BENCHMARK';
      result: BenchmarkSimulationResult;
    }
  | {
      id: number;
      ok: true;
      type: 'SIMULATE_ALL_BENCHMARKS';
      result: BenchmarkSimulationResult[];
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

self.onmessage = (event: MessageEvent<ComputeWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'SIMULATE_BENCHMARK') {
      const { preset, config, profile, calc, alignedToMasterA } = req.payload;
      const result = simulateBenchmark(preset, config, profile, calc, alignedToMasterA);
      const res: ComputeWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'SIMULATE_BENCHMARK',
        result,
      };
      self.postMessage(res);
      return;
    }

    if (req.type === 'SIMULATE_ALL_BENCHMARKS') {
      const { config, profile, calc, alignedToMasterA } = req.payload;
      const result = BENCHMARK_PRESETS.map((preset) =>
        simulateBenchmark(preset, config, profile, calc, alignedToMasterA)
      );
      const res: ComputeWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'SIMULATE_ALL_BENCHMARKS',
        result,
      };
      self.postMessage(res);
    }
  } catch (err) {
    const res: ComputeWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Error en cálculo en segundo plano.',
    };
    self.postMessage(res);
  }
};
