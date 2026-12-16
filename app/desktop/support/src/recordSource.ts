import { packMatches } from "./packSource";
import type { PackInfoDto, Record as TicketRecord } from "./types";

// Demo flags live with the record, even when the user has selected a different pack.
export function isDemoRecord(record: TicketRecord | null, pack?: PackInfoDto | null): boolean {
  if (!record) return false;
  try {
    const result = JSON.parse(record.result_json);
    if (result?.pack_demo === true || result?.external?.demo === true || (Array.isArray(result?.pack_sources) && result.pack_sources.some((item: { demo: boolean }) => item?.demo))) return true;
  } catch { /* Older records may only carry a pack identifier. */ }
  return !!record.pack_id && (/demo/i.test(record.pack_id) || (
    pack?.demo === true && packMatches(pack, record)
  ));
}
