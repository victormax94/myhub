import { randomBytes } from "node:crypto";

/** Codifica Crockford Base32 usata dagli ULID (senza I, L, O, U). */
const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(value: bigint, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out = ENCODING.charAt(Number(value & 31n)) + out;
    value >>= 5n;
  }
  return out;
}

/**
 * Genera un identificativo ordinabile (ispirato agli ULID): 48 bit di
 * timestamp + 80 bit casuali, codificati in 26 caratteri. Il prefisso
 * (prj_, tsk_, nte_) rende gli ID stabili e riconoscibili: non cambiano
 * mai durante la vita del record, nemmeno dopo aggiornamenti.
 */
export function newId(prefix: "prj" | "tsk" | "nte"): string {
  const time = BigInt(Date.now());
  const randomness = BigInt(`0x${randomBytes(10).toString("hex")}`);
  const value = (time << 80n) | randomness;
  return `${prefix}_${encodeBase32(value, 26)}`;
}
