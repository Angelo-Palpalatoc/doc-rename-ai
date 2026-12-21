import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { buildRenamedZip } from "../export";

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

it("rejects empty export batches", async () => {
  await expect(buildRenamedZip([])).rejects.toThrow("at least one");
});
