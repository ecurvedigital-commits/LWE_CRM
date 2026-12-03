import type { DocumentType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { removeFile, sniffMatches } from "../middleware/upload.js";
import { ApiError } from "../utils/errors.js";
import { logActivity } from "./lead.service.js";

export async function storeUploadedFiles(files: Express.Multer.File[], opts: { patientId: string; leadId?: string | null; type: DocumentType; userId: string }) {
  for (const f of files) {
    if (!sniffMatches(f.path, f.mimetype)) {
      files.forEach((x) => removeFile(x.filename));
      throw ApiError.badRequest(`${f.originalname} does not look like a valid ${f.mimetype} file`);
    }
  }
  const docs = [];
  for (const f of files) {
    docs.push(
      await prisma.patientDocument.create({
        data: { patientId: opts.patientId, leadId: opts.leadId ?? null, type: opts.type, fileName: f.originalname.slice(0, 200), storageKey: f.filename, mimeType: f.mimetype, sizeBytes: f.size, uploadedById: opts.userId },
      }),
    );
  }
  if (opts.leadId && docs.length) {
    await logActivity(prisma, opts.leadId, opts.userId, "DOCUMENT", `Uploaded ${docs.map((d) => d.fileName).join(", ")}`);
  }
  return docs;
}
