/**
 * Locks and opens the recovery copies. Byte-compatible with
 * `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt`, so a copy can be opened without this code:
 *   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in copy.dump.enc -out copy.dump
 */
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from "node:crypto"
import { SafeError } from "./backupSettings.mjs"

const MAGIC = Buffer.from("Salted__")
const CIPHER = "aes-256-cbc"

function keyAndIv(passphrase, salt) {
  const bytes = pbkdf2Sync(passphrase, salt, 600000, 48, "sha256")
  return [bytes.subarray(0, 32), bytes.subarray(32)]
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

export function lockBytes(plain, passphrase) {
  const salt = randomBytes(8)
  const cipher = createCipheriv(CIPHER, ...keyAndIv(passphrase, salt))
  return Buffer.concat([MAGIC, salt, cipher.update(plain), cipher.final()])
}

/**
 * CBC carries no checksum: a wrong password usually fails here but can, rarely, give back garbage.
 * Callers that must be sure compare sha256 with the manifest.
 */
export function unlockBytes(locked, passphrase) {
  const refused = () => new SafeError("Could not open the copy: wrong password or damaged file.")
  if (locked.length < 32 || !locked.subarray(0, 8).equals(MAGIC)) throw refused()
  const decipher = createDecipheriv(CIPHER, ...keyAndIv(passphrase, locked.subarray(8, 16)))
  try {
    return Buffer.concat([decipher.update(locked.subarray(16)), decipher.final()])
  } catch {
    throw refused()
  }
}
