import { unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { buildRenamedZip, planExportNames, saveBatchToFolder } from "../export";
import * as rules from "../rules";

it("builds a client-side ZIP with exact source bytes and (1), (2) collision suffixes", async () => {
  const bytesA = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const bytesB = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32]);
  const bytesC = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  const fileA = new File([bytesA], "scan_001.pdf", { type: "application/pdf" });
  const fileB = new File([bytesB], "scan_002.pdf", { type: "application/pdf" });
  const fileC = new File([bytesC], "scan_003.png", { type: "image/png" });

  const blob = await buildRenamedZip([
    { file: fileA, targetName: "Acme Corp." },
    { file: fileB, targetName: "Acme Corp." },
    { file: fileC, targetName: "Acme Corp." },
  ]);

  const unpacked = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(Object.keys(unpacked).sort()).toEqual([
    "Acme Corp (1).pdf",
    "Acme Corp.pdf",
    "Acme Corp.png",
  ]);
  expect(unpacked["Acme Corp.pdf"]).toEqual(bytesA);
  expect(unpacked["Acme Corp (1).pdf"]).toEqual(bytesB);
  expect(unpacked["Acme Corp.png"]).toEqual(bytesC);
});

it("includes an optional spreadsheet report with final filenames and literal text", async () => {
  const inputs = [
    { file: new File(["a"], "=1+1.pdf"), targetName: "Acme" },
    { file: new File(["b"], 'scan,"2".pdf'), targetName: "Acme", wasHumanEdited: true },
  ];
  const zip = await buildRenamedZip(inputs, { includeRenameReport: true });
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  expect(new TextDecoder().decode(files["rename-report.csv"])).toBe(
    "Original filename,New filename,Status\r\n\"'=1+1.pdf\",\"Acme.pdf\",\"Renamed\"\r\n" +
    "\"scan,\"\"2\"\".pdf\",\"Acme (1).pdf\",\"Edited\"",
  );
  expect(files["audit_manifest.json"]).toBeUndefined();
});

it("rejects empty export batches", async () => {
  await expect(buildRenamedZip([])).rejects.toThrow("at least one");
});

it("uses identical date and duplicate handling for ZIP and folder exports", async () => {
  const items = ["a", "b", "c", "d", "d"].map((sha256, index) => ({
    file: new File([sha256], "scan.PDF"),
    targetName: index === 1 ? "ACME" : "Acme.",
    documentDate: index === 3 ? "2024-03-01" : "2024-02-29",
    sha256,
  }));
  const expected = [
    "Acme.pdf", "ACME - 2024-02-29.pdf", "Acme - 2024-02-29 (1).pdf",
    "Acme - 2024-03-01.pdf", "Acme (1).pdf",
  ];
  const zip = await buildRenamedZip(items);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  expect(Object.keys(entries)).toEqual(expected);
  expect(new TextDecoder().decode(entries[expected[2]])).toBe("c");

  const written: string[] = [];
  vi.stubGlobal("window", {
    showDirectoryPicker: async () => ({
      async *keys() {},
      getFileHandle: async (name: string) => ({
        createWritable: async () => ({
          write: async () => written.push(name),
          close: async () => {},
        }),
      }),
    }),
  });
  try {
    await saveBatchToFolder(items);
    expect(written).toEqual(expected);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opts into the same collision-resolved manifest in ZIP and folder without counting it as a document", async () => {
  const items = ["first", "second"].map((name, i) => ({
    file: new File([name], name + ".pdf"), targetName: "Acme", sha256: name,
    wasHumanEdited: i === 1, approvedAt: i === 1 ? "2026-12-23T09:00:00.000Z" : null,
  }));
  const options = { includeAuditManifest: true };
  const zip = await buildRenamedZip(items, options);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  const manifest = entries["audit_manifest.json"];
  expect(JSON.parse(new TextDecoder().decode(manifest)).files).toMatchObject([
    { original_filename: "first.pdf", final_filename: "Acme.pdf", sha256: "first", was_human_edited: false, approved_at: null },
    { original_filename: "second.pdf", final_filename: "Acme (1).pdf", sha256: "second", was_human_edited: true, approved_at: "2026-12-23T09:00:00.000Z" },
  ]);
  const written = new Map<string, Uint8Array>();
  vi.stubGlobal("window", {
    showDirectoryPicker: async () => ({
      async *keys() { yield* written.keys(); },
      getFileHandle: async (name: string, opts?: FileSystemGetFileOptions) => {
        if (!opts?.create && !written.has(name)) throw new DOMException("missing", "NotFoundError");
        return { createWritable: async () => ({
          write: async (data: ArrayBuffer) => written.set(name, new Uint8Array(data)),
          close: async () => {},
        }) };
      },
    }),
  });
  try {
    expect(await saveBatchToFolder(items, options)).toEqual({
      savedCount: 2, filenames: ["Acme.pdf", "Acme (1).pdf"],
    });
    expect(written.get("audit_manifest.json")).toEqual(manifest);
    expect(await saveBatchToFolder(items, options)).toEqual({
      savedCount: 2, filenames: ["Acme (2).pdf", "Acme (3).pdf"],
    });
    expect(written.get("audit_manifest.json")).toEqual(manifest);
    const nextManifest = JSON.parse(new TextDecoder().decode(written.get("audit_manifest (1).json")));
    expect(nextManifest.files.map((file: { final_filename: string }) => file.final_filename))
      .toEqual(["Acme (2).pdf", "Acme (3).pdf"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reserves the manifest before allocating document names only when requested", () => {
  const items = [{ file: new File([], "input.pdf"), targetName: "audit_manifest" }];
  const allocate = rules.allocateFilename;
  const allocator = vi.spyOn(rules, "allocateFilename");
  try {
    // Simulate a future document format that can share the manifest extension.
    allocator.mockImplementation((name, _extension, existing) =>
      allocate(name, ".json", existing),
    );
    expect(planExportNames(items)).toEqual(["audit_manifest.json"]);
    expect(planExportNames(items, { includeAuditManifest: true })).toEqual(["audit_manifest (1).json"]);
  } finally {
    allocator.mockRestore();
  }
});
