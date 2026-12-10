---
title: Modelo de amenazas y límites de seguridad de Virvi Proof
description: Separación honesta entre garantías verificables de forma independiente, garantías operativas que confían en Virvi, alcance implementado y lista de revisión de auditoría externa.
---

# Virvi Proof — Modelo de amenazas y límites de seguridad

**Tu identidad. Tus claves. Tu prueba.**

Virvi Proof separa la identidad digital persistente (`urn:virvi:identity:<uuid>`) de las credenciales de firma reemplazables, los vínculos de cuentas externas y las sesiones ordinarias de inicio de sesión. Este documento establece con honestidad qué es **verificable matemáticamente sin confiar en Virvi**, qué **depende de la infraestructura de Virvi** y qué **queda fuera del alcance de la criptografía por sí sola**.

## 1. Límite de garantías: verificable de forma independiente vs. confianza en Virvi

### Garantías verificables de forma independiente (cero confianza en la API de Virvi al verificar)

Con `@virvixr/proof-verify` (Web Crypto, cero dependencias en tiempo de ejecución) más un `manifest.json` descargado o una Huella Génesis fijada, cualquier verificador puede comprobar **100% sin conexión**:

1. **Posesión criptográfica de una clave de firma:** la aserción WebAuthn o firma ML-DSA fue producida por la clave privada correspondiente sobre el sobre canónico RFC 8785 + SHA-384 con separación de dominio.
2. **Integridad de todas las declaraciones vinculadas:** `version`, `mode`, `issuer`, `rpId`, `identity`, `purpose`, `proofId`, `challenge`, `issuedAt`, `notBefore`, `expiresAt`, `context`, `credentialId` y `keyFingerprint` no pueden alterarse sin invalidar la firma.
3. **Origen, RP ID y banderas UP/UV:** el autenticador atestó el origen `https://virvi.io`, `SHA-256(rpId)` de `virvi.io`, Presencia del Usuario (`UP=1`) y Verificación del Usuario (`UV=1`).
4. **Integridad de la cadena hash de continuidad:** cada evento de `continuityLog` forma una cadena SHA-384 ininterrumpida desde `seq=1` (`identity_created`).
5. **Ancla génesis fuera de banda (opcional):** publicar tu `genesisFingerprint` SHA-384 en DNS TXT (`_virvi-proof.<dominio>`) o en `https://<dominio>/.well-known/virvi-proof.json` permite detectar cualquier sustitución del registro raíz.
6. **Clave raíz de recuperación sin conexión independiente del dominio:** generada localmente en el navegador (`ECDSA P-384` / `Ed25519`), cuya clave privada nunca se envía a Virvi.

### Garantías operativas que confían en Virvi

- **Actualidad del directorio de claves y revocaciones:** Virvi sirve el estado en vivo de credenciales, marcas de revocación, reportes de cuentas comprometidas y retenciones activas de recuperación (mitigado por compilaciones reproducibles en `/api/transparency` y manifiestos públicos descargables).
- **Consumo atómico de desafíos de un solo uso:** aplicado en base de datos (`WHERE consumed_at IS NULL`) para desafíos en vivo y ceremonias WebAuthn.
- **Aplicación de la ventana de retención de recuperación:** de 24 a 168 horas (48 h por defecto) con alertas inmediatas antes de permitir completar una recuperación.

## 2. Amenazas residuales y limitaciones honestas

- **Ataques de retransmisión en tiempo real y coerción:** los desafíos en vivo evitan la repetición de pruebas pasadas, pero requieren que el firmante revise el destinatario, la plataforma y el contexto en el paso antiretransmisión antes de aprobar WebAuthn.
- **Repetición de Pruebas Rápidas dentro de su ventana:** las Pruebas Rápidas (5 minutos por defecto) son portables por diseño; usa Desafíos en Vivo para conversaciones activas.
- **Dispositivo comprometido o malware local:** el malware en el navegador o sistema operativo puede engañar al usuario; las claves vinculadas a hardware (`BE=0`) y políticas multifactor reducen el impacto.
- **Bóvedas de passkeys sincronizadas en la nube:** dos dispositivos que comparten la misma bóveda de passkeys en la nube comparten un único dominio de fallo; Virvi los agrupa como **1 solo factor**.
- **Pérdida permanente de continuidad:** si pierdes **todas** tus credenciales WebAuthn autorizadas **y** tu Kit de Recuperación sin Conexión (y no tienes recuperación por guardianes), la continuidad termina de forma permanente. Ningún restablecimiento por correo, billetera Ethereum ni ticket de soporte puede transferir una identidad establecida.
- **Autenticación ≠ confiabilidad ni identidad legal:** una prueba válida demuestra continuidad criptográfica con una identidad digital, no identidad civil ni solvencia moral.

## 3. Agilidad criptográfica post-cuántica / CNSA 2.0

- **SHA-384 en todo el protocolo:** huellas de claves, huellas génesis, cadenas de continuidad y sumas de verificación de exportación utilizan SHA-384 (piso cuántico de 192 bits de CNSA 2.0).
- **Sobres sin límite estrecho y cofirmas híbridas:** admite artefactos de hasta 64 KB y firmas híbridas `WebAuthn + ML-DSA-65 / ML-DSA-87` (NIST FIPS 204).

## 4. Lista de verificación para auditoría externa

Antes de usar Virvi Proof como infraestructura de identidad de alto riesgo, una revisión de seguridad independiente debe enfocarse en:
1. Ceremonias WebAuthn y consumo atómico de tokens de paso adicional (`apps/server/src/proof/service.ts`).
2. Verificador sin conexión (`packages/proof-verify`): conversión ASN.1 DER ↔ P1363, casos borde de RFC 8785 JCS y rechazo de campos extra.
3. Condiciones de carrera en retenciones de recuperación bajo `SELECT ... FOR UPDATE`.
4. Protección SSRF y reenlace DNS en vínculos externos (`apps/server/src/proof/bindings.ts`).
5. Aislamiento del lado del cliente del Kit de Recuperación (`privateKeyJwk` nunca en red, registros ni `localStorage`).
6. Endurecimiento operativo: copias de seguridad cifradas de Postgres, `PROOF_RP_ID=virvi.io` bloqueado en producción y redacción de códigos en logs.
