---
title: Atestaciones comunitarias entre pares (Fase 2)
description: Formato criptográfico, garantías de diseño sin puntajes sociales y modelo de amenazas para las atestaciones firmadas entre pares en Virvi Proof.
sidebar:
  order: 6
---

La Fase 2 de Virvi Proof (`LIV-274`) introduce **Atestaciones comunitarias entre pares**: avales específicos, firmados criptográficamente, revocables y opcionalmente con vencimiento entre dos identidades de Virvi Proof.

Las atestaciones entre pares **no** son un puntaje de crédito social ni una calificación de reputación. Cada atestación registra una afirmación concreta emitida por un titular identificado sobre la clave génesis inmutable de otra identidad, firmada con claves post-cuánticas NIST FIPS 204 (`ML-DSA-65` o `ML-DSA-87`) y verificable sin conexión.

## Invariantes de seguridad

1. **Separación estricta de dominio y esquema**
   - Se firman bajo `virvi-proof:peer-attestation:v1` con `kind: "peer_attestation"`.
   - `verifyProof()` las rechaza como pruebas de identidad humana y siempre devuelve `canAuthorizeHumanIdentity: false` e `isReputationScore: false`.
2. **Categorías concretas de afirmación (sin colapso a puntajes numéricos)**
   - Solo se aceptan cinco categorías explícitas:
     - `met_in_person` — El atestante conoció en persona al sujeto.
     - `collaborated_with` — El atestante colaboró directamente con el sujeto en un proyecto o evento.
     - `verified_creator` — El atestante confirma la autoría de una obra o marca (opcionalmente vinculada a `contentSha256`).
     - `trusted_host` — El atestante confirma que el sujeto organizó o moderó un evento comunitario real.
     - `key_continuity_witness` — El atestante presenció de manera independiente la continuidad de la clave génesis fuera de banda.
   - Cualquier categoría arbitraria o tipo puntaje se rechaza (`ATTESTATION_CATEGORY_FORBIDDEN`).
3. **Prohibición de autoatestación**
   - Tanto el URN como la huella génesis del atestante deben diferir de los del sujeto (`SELF_ATTESTATION_FORBIDDEN`).
4. **Vínculo inmutable a clave génesis**
   - Cada atestación compromete el `subjectGenesisFingerprint` SHA-384 de 96 caracteres hexadecimales, impidiendo sustituciones de usuario (`SUBJECT_MANIFEST_MISMATCH`).
5. **Revocabilidad obligatoria y ciclo de vida honesto**
   - Toda atestación incluye `revocationHandle` y `expiresAt: number | null`. Las atestaciones revocadas o vencidas fallan (`valid: false`) conservando `cryptographicallyAuthentic: true` y `temporalStatus` honesto. Si la credencial del atestante fue revocada antes o al momento de emisión (`revokedAt <= issuedAt`), falla cerrado (`ATTESTER_CREDENTIAL_REVOKED_BEFORE_ISSUE`).

## Ejemplo de verificación sin conexión

```ts
import { verifyPeerAttestation } from '@virvixr/proof-verify'

const result = await verifyPeerAttestation(attestation, {
  attesterManifest,
  subjectManifest,
  expectedCategory: 'met_in_person',
  revokedAttestationIds: revokedSet,
})

// Afirmación específica firmada — nunca un puntaje ni sustituto de prueba de identidad:
// result.valid === true
// result.isReputationScore === false
// result.canAuthorizeHumanIdentity === false
```
