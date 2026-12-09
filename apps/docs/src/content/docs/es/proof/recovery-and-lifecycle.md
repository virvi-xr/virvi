---
title: Ciclo de vida de credenciales, política de recuperación y lista de autenticadores
description: Reglas de independencia de factores, retención de seguridad de 48 horas, exportaciones portables sin conexión y matriz de pruebas de autenticadores para Virvi Proof.
---

## 1. Almacenamiento de credenciales e independencia de factores

Virvi Proof determina las propiedades de almacenamiento estrictamente a partir de las banderas WebAuthn (`BE` Backup Eligible, `BS` Backup State y `AAGUID`), nunca a partir de etiquetas escritas por el usuario:

- **Clave vinculada al dispositivo (`BE=0`, `BS=0`):** la clave privada no puede salir del autenticador (por ejemplo, YubiKey 5, Windows Hello con TPM, autenticador de plataforma no sincronizado). Cada clave vinculada cuenta como **1 factor independiente**.
- **Passkey sincronizado (`BE=1`):** la clave privada se sincroniza en la nube (iCloud Keychain, Google Password Manager, 1Password). Varios passkeys sincronizados con el mismo AAGUID de proveedor —o sin atestación (`AAGUID` cero)— colapsan en **1 solo factor**.
- **Clave raíz de recuperación sin conexión (`ECDSA P-384` / `Ed25519`):** generada localmente en tu navegador y guardada sin conexión. Cuenta como un factor independiente de recuperación.

Activar **«Requerir 2 credenciales de firma independientes para cambios de política y recuperación»** exige al menos **2 grupos independientes de firma WebAuthn activos** (por ejemplo, un passkey sincronizado + una YubiKey física, o dos claves vinculadas a dispositivos).

## 2. Kit de recuperación sin conexión y retención de seguridad de 48 horas

1. **Generación exclusivamente local:** tu navegador genera un par ECDSA P-384 con Web Crypto, firma un reto de posesión localmente, envía **solo la clave pública JWK y la firma** a Virvi, y descarga `virvi-recovery-kit-<handle>.json` para guardarlo sin conexión.
2. **Sin atajos débiles:** restablecer contraseñas, enlaces de correo electrónico, firmas de wallet Ethereum o tickets de soporte de Virvi **nunca** pueden iniciar ni completar una recuperación de identidad.
3. **Retención de seguridad con demora (48 h por defecto, configurable entre 24 y 168 h):**
   - Iniciar la recuperación requiere una firma criptográfica nueva del Kit de Recuperación sobre un nonce de servidor de un solo uso (≥256 bits).
   - Virvi publica de inmediato `recovery_initiated` en el registro público de continuidad SHA-384, muestra un banner visible en `/proof/[handle]/` y envía alertas urgentes en la app y por correo.
   - Completar la recuperación queda bloqueado (`425 recovery_hold_active`) hasta que expire la ventana.
4. **Congelación / objeción instantánea:** cualquier credencial WebAuthn autorizada (con verificación `UV` nueva) puede pulsar **Congelar y cancelar recuperación ahora** durante la ventana de espera, bloqueando el intento al instante y registrando `recovery_objected` e `incident_notice`.

## 3. Exportación portable sin conexión (`.zip`)

Los titulares autenticados pueden descargar `/api/proof/identities/:id/export.zip` en cualquier momento. El archivo incluye `manifest.json`, `profile.json`, `security-events.json`, `bindings.json`, `recovery-methods.json`, `recovery-requests.json`, `proofs/*.virviproof.json` y `bundle-checksums.sha384.json` para verificación independiente al 100% sin conexión.
