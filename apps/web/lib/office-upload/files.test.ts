import { describe, expect, it } from "vitest";
import { ACCEPT, doneMessage, fileProblem, formatSize, linkRequest, officeMime, recordItem, type FileLink, type Prepared } from "./files";

const MB = 1024 * 1024;
const f = (name: string, type: string, size = 1000) => ({ name, type, size });

describe("officeMime", () => {
  it("takes the browser's type, its aliases, and the extension when the system gives none", () => {
    expect(officeMime("image/jpeg", "a.jpg")).toBe("image/jpeg");
    expect(officeMime("audio/x-m4a", "call.m4a")).toBe("audio/mp4");
    expect(officeMime("", "IMG_1.HEIC")).toBe("image/heic");
    expect(officeMime("application/octet-stream", "scan.JPEG")).toBe("image/jpeg");
    expect(officeMime("", "clip.3gp")).toBe("video/3gpp");
    expect(officeMime("", "estimate.docx")).toMatch(/wordprocessingml/);
  });
  it("does not let a name rescue a type we refuse", () => {
    expect(officeMime("text/html", "claim.pdf")).toBeNull();
    expect(officeMime("image/svg+xml", "logo.svg")).toBeNull();
    expect(officeMime("", "setup.exe")).toBeNull();
    expect(officeMime("", "noextension")).toBeNull();
  });
  it("offers jpeg, heic and Office files in the picker", () => {
    for (const e of [".jpg", ".jpeg", ".heic", ".pdf", ".docx", ".xlsx"]) expect(ACCEPT.split(",")).toContain(e);
  });
});

describe("fileProblem", () => {
  it("names the reason", () => {
    expect(fileProblem(f("a.jpg", "image/jpeg"))).toBeNull();
    expect(fileProblem(f("a.zip", "application/zip"))).toBe("This file type can't be added");
    expect(fileProblem(f("a.pdf", "application/pdf", 0))).toBe("This file is empty");
    expect(fileProblem(f("a.jpg", "image/jpeg", 21 * MB))).toBe("Larger than 20 MB.");
    expect(fileProblem(f("a.docx", "", 26 * MB))).toBe("Larger than 25 MB.");
    expect(fileProblem(f("a.mp4", "video/mp4", 299 * MB))).toBeNull();
  });
});

describe("what is sent", () => {
  const p: Prepared = {
    sha256: "a".repeat(64), mime: "image/jpeg", capturedAt: "2026-12-15T10:00:00.000Z", capturedFrom: "exif", latitude: 18.5, longitude: 73.8, media: null,
    copies: [{ width: 512, sha256: "b".repeat(64), blob: new Blob(["1234"]), pixelWidth: 512, pixelHeight: 384 }],
  };
  it("asks for the file and its copies, and records them under the signed keys", () => {
    expect(linkRequest(p, 99)).toEqual({ sha256: p.sha256, mime: "image/jpeg", size: 99, copies: [{ width: 512, sha256: "b".repeat(64), size: 4 }] });
    const put = { url: "u", headers: {} };
    const link: FileLink = { sha256: p.sha256, status: "upload", storage_path: "cases/x", ...put, copies: [{ width: 512, sha256: "b".repeat(64), storage_path: "derived/x", ...put }] };
    expect(recordItem(p, { name: "rc.jpg", size: 99 }, link)).toMatchObject({
      storage_path: "cases/x", size_bytes: 99, original_filename: "rc.jpg", capture_time_source: "exif",
      copies: [{ width: 512, storage_path: "derived/x", size_bytes: 4, pixel_width: 512, pixel_height: 384 }],
    });
    expect(recordItem(p, { name: "rc.jpg", size: 99 }, { sha256: p.sha256, status: "already_stored", storage_path: "cases/x" }).copies).toEqual([]);
  });
});

it("says what happened", () => {
  expect(doneMessage(3, 0)).toBe("3 files added.");
  expect(doneMessage(1, 2)).toBe("1 file added. 2 files already on the case.");
  expect(doneMessage(0, 1)).toBe("This file is already on the case.");
  expect(formatSize(10)).toBe("1 KB");
  expect(formatSize(2.5 * MB)).toBe("2.5 MB");
});
