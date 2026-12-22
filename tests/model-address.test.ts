import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CruisePage from "../app/cruise/[vehicleId]/page";
import { loadCarModel } from "../components/cruise/carGltf";
import versions from "../lib/assets/versions.json";
import { MODELS } from "../lib/cruise/models";
import { getVehicle } from "../lib/vehicles";

type Progress = (e: { lengthComputable: boolean; loaded: number; total: number }) => void;

const { loadAsync } = vi.hoisted(() => ({ loadAsync: vi.fn<(url: string, onProgress: Progress) => Promise<never>>() }));

vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    loadAsync = loadAsync;
    setDRACOLoader() {}
    setMeshoptDecoder() {}
  },
}));
vi.mock("three/examples/jsm/loaders/DRACOLoader.js", () => ({
  DRACOLoader: class {
    setDecoderPath() {}
    preload() {}
  },
}));

const modelVersions = new Map(Object.entries(versions).map(([id, v]) => [id, v.model]));

function vehicleOf(id: string) {
  const vehicle = getVehicle(id);
  if (!vehicle) throw new Error(`no vehicle ${id}`);
  return vehicle;
}

async function pageAddress(id: string) {
  const page = (await CruisePage({ params: Promise.resolve({ vehicleId: id }), searchParams: Promise.resolve({}) })) as ReactElement<{ modelUrl?: string }>;
  return page.props.modelUrl;
}

beforeEach(() => {
  loadAsync.mockReset().mockRejectedValue(new Error("offline"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the car model's address", () => {
  it.each(Object.keys(MODELS))("is versioned, and the same for the page and the loader: %s", async (id) => {
    const version = modelVersions.get(id);
    expect(version).toMatch(/^[0-9a-f]{10}$/);
    await loadCarModel(vehicleOf(id));
    expect(loadAsync).toHaveBeenCalledOnce();
    const loaded = loadAsync.mock.calls[0][0];
    expect(loaded).toBe(`/vehicles/${id}/${MODELS[id].file}?v=${version}`);
    expect(await pageAddress(id)).toBe(loaded);
  });

  it("is absent for a car with no model", async () => {
    const id = "supra_mk4";
    const entry = MODELS[id];
    delete MODELS[id];
    try {
      expect(await pageAddress(id)).toBeUndefined();
      expect(await loadCarModel(vehicleOf(id))).toBeNull();
      expect(loadAsync).not.toHaveBeenCalled();
    } finally {
      MODELS[id] = entry;
    }
  });

  it("stays the same when a failed load is tried again, and progress is still reported", async () => {
    loadAsync.mockImplementation(async (_url, onProgress) => {
      onProgress({ lengthComputable: true, loaded: 1, total: 4 });
      onProgress({ lengthComputable: false, loaded: 2, total: 0 });
      throw new Error("offline");
    });
    const onProgress = vi.fn();
    const vehicle = vehicleOf("supra_mk4");
    expect(await loadCarModel(vehicle, onProgress)).toBeNull();
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(0.25);
    expect(await loadCarModel(vehicle, onProgress)).toBeNull();
    expect(loadAsync.mock.calls[1][0]).toBe(loadAsync.mock.calls[0][0]);
  });
});
