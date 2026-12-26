import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { env } from "../config/env.js";
import { ApiError } from "../utils/errors.js";

export const uploadDir = path.resolve(env.UPLOAD_DIR);
fs.mkdirSync(uploadDir, { recursive: true });

const ALLOWED: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "image/gif": [".gif"],
  "image/heic": [".heic"],
  "image/heif": [".heif"],
  "video/mp4": [".mp4"],
  "video/3gpp": [".3gp"],
  "video/quicktime": [".mov"],
  "video/webm": [".webm"],
  "audio/mpeg": [".mp3"],
  "audio/ogg": [".ogg", ".oga", ".opus"],
  "audio/opus": [".opus"],
  "audio/mp4": [".m4a"],
  "audio/x-m4a": [".m4a"],
  "audio/aac": [".aac"],
  "audio/amr": [".amr"],
  "audio/wav": [".wav"],
  "audio/webm": [".weba"],
  "application/msword": [".doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.ms-excel": [".xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.ms-powerpoint": [".ppt"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "text/plain": [".txt"],
  "text/csv": [".csv"],
  "application/rtf": [".rtf"],
  "text/rtf": [".rtf"],
  "application/dicom": [".dcm"],
  "application/zip": [".zip"],
  "application/x-zip-compressed": [".zip"], // the name Windows browsers use
  "application/vnd.rar": [".rar"],
  "application/x-rar-compressed": [".rar"],
  "application/x-compressed": [".rar", ".7z", ".zip"],
  "application/x-7z-compressed": [".7z"],
  "application/octet-stream": [".dcm", ".rar", ".7z", ".heic", ".heif", ".opus"], // types the browser does not know
};

/** Files are stored under random names outside any static path and only served through an authorised route. */
export const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "")}`),
  }),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED[file.mimetype]?.includes(ext)) return cb(ApiError.badRequest(`File type not allowed: ${file.originalname}. Allowed: PDF, images, video, audio, Office docs, CSV, text, DICOM, ZIP.`));
    cb(null, true);
  },
});

/** Checks the first bytes of PDFs / images so a renamed executable can't pass as a report. */
export function sniffMatches(filePath: string, mime: string) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(12);
  fs.readSync(fd, buf, 0, 12, 0);
  fs.closeSync(fd);
  if (mime === "application/pdf") return buf.subarray(0, 4).toString() === "%PDF";
  if (mime === "image/png") return buf[0] === 0x89 && buf.subarray(1, 4).toString() === "PNG";
  if (mime === "image/jpeg") return buf[0] === 0xff && buf[1] === 0xd8;
  if (mime === "image/webp") return buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP";
  return true;
}

export function removeFile(storageKey: string) {
  fs.rm(path.join(uploadDir, path.basename(storageKey)), { force: true }, () => undefined);
}
