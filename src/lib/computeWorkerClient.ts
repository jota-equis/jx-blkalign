import {
  BENCHMARK_PRESETS,
  simulateBenchmark,
  type BenchmarkPreset,
  type BenchmarkSimulationResult,
} from './benchmarkEngine';
import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from '../workers/computeWorker';

interface PendingTask {
  resolve: (value: any) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Strict Singleton coordinator for the lightweight background compute Web Worker.
 * Automatically falls back to synchronous execution if Web Workers are unavailable.
 */
class ComputeWorkerCoordinator {
  private static instance: ComputeWorkerCoordinator | null = null;
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingTask>();

  private constructor() {}

  static getInstance(): ComputeWorkerCoordinator {
    if (!ComputeWorkerCoordinator.instance) {
      ComputeWorkerCoordinator.instance = new ComputeWorkerCoordinator();
    }
    return ComputeWorkerCoordinator.instance;
  }

  private ensureWorker(): Worker | null {
    if (this.workerDisabled || typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(new URL('../workers/computeWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<ComputeWorkerResponse>) => {
        const msg = event.data;
        const task = this.pending.get(msg.id);
        if (!task) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          task.resolve(msg.result);
        } else {
          task.reject(new Error(msg.error));
        }
      };
      worker.onerror = () => {
        this.workerDisabled = true;
        this.worker?.terminate();
        this.worker = null;
        for (const [, task] of this.pending) {
          task.reject(new Error('WORKER_FALLBACK'));
        }
        this.pending.clear();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  async simulateBenchmarkAsync(
    preset: BenchmarkPreset,
    config: OptimizerConfig,
    profile: SsdHardwareProfile,
    calc: GeometryCalculationResult,
    alignedToMasterA: boolean
  ): Promise<BenchmarkSimulationResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      return simulateBenchmark(preset, config, profile, calc, alignedToMasterA);
    }

    const id = this.nextId++;
    const req: ComputeWorkerRequest = {
      id,
      type: 'SIMULATE_BENCHMARK',
      payload: { preset, config, profile, calc, alignedToMasterA },
    };

    try {
      return await new Promise<BenchmarkSimulationResult>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage(req);
      });
    } catch {
      return simulateBenchmark(preset, config, profile, calc, alignedToMasterA);
    }
  }

  async simulateAllBenchmarksAsync(
    config: OptimizerConfig,
    profile: SsdHardwareProfile,
    calc: GeometryCalculationResult,
    alignedToMasterA: boolean
  ): Promise<BenchmarkSimulationResult[]> {
    const worker = this.ensureWorker();
    if (!worker) {
      return BENCHMARK_PRESETS.map((preset) =>
        simulateBenchmark(preset, config, profile, calc, alignedToMasterA)
      );
    }

    const id = this.nextId++;
    const req: ComputeWorkerRequest = {
      id,
      type: 'SIMULATE_ALL_BENCHMARKS',
      payload: { config, profile, calc, alignedToMasterA },
    };

    try {
      return await new Promise<BenchmarkSimulationResult[]>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage(req);
      });
    } catch {
      return BENCHMARK_PRESETS.map((preset) =>
        simulateBenchmark(preset, config, profile, calc, alignedToMasterA)
      );
    }
  }
}

export const computeWorkerClient = ComputeWorkerCoordinator.getInstance();
