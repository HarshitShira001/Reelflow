import crypto from "node:crypto";

/**
 * EncryptedSecret structure conforming to DB_Design.md Section 4 & 5.7:
 * { algorithm: 'A256GCM', keyVersion: number, nonce: string (base64), ciphertext: string (base64), tag: string (base64) }
 * Associated data includes owner/connection ID and secret purpose.
 */
export interface EncryptedSecret {
  algorithm: "A256GCM";
  keyVersion: number;
  nonce: string; // base64
  ciphertext: string; // base64
  tag: string; // base64
}

const DEFAULT_DEV_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/**
 * Resolve 32-byte cryptographic key for AES-256-GCM.
 */
function getKey(): Buffer {
  const envKey = process.env.TOKEN_ENCRYPTION_KEY;
  if (!envKey) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("TOKEN_ENCRYPTION_KEY environment variable is required in production.");
    }
    return Buffer.from(DEFAULT_DEV_KEY, "hex");
  }
  if (envKey.length === 64 && /^[0-9a-fA-F]+$/.test(envKey)) {
    return Buffer.from(envKey, "hex");
  }
  // Derive 32-byte key via SHA-256 if arbitrary passphrase provided
  return crypto.createHash("sha256").update(envKey).digest();
}

/**
 * Encrypt a plaintext secret using AES-256-GCM with authenticated associated data.
 */
export function encryptSecret(
  plaintext: string,
  associatedData: string,
  keyVersion: number = 1
): EncryptedSecret {
  const key = getKey();
  const nonce = crypto.randomBytes(12); // standard 96-bit IV for AES-GCM

  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(associatedData, "utf8"));

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    algorithm: "A256GCM",
    keyVersion,
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: tag.toString("base64"),
  };
}

/**
 * Decrypt an EncryptedSecret using AES-256-GCM and verify authenticated associated data.
 */
export function decryptSecret(secret: EncryptedSecret, associatedData: string): string {
  if (secret.algorithm !== "A256GCM") {
    throw new Error(`Unsupported encryption algorithm: ${secret.algorithm}`);
  }

  const key = getKey();
  const nonce = Buffer.from(secret.nonce, "base64");
  const ciphertext = Buffer.from(secret.ciphertext, "base64");
  const tag = Buffer.from(secret.tag, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

