---
title: Recuperación por guardianes M-de-N (Fase 2)
description: Protocolo criptográfico de quórum, ventana de retención anticolusión, resistencia ante DoS y modelo de amenazas para la recuperación por guardianes M-de-N en Virvi Proof.
sidebar:
  order: 7
---

La Fase 2 de Virvi Proof (`LIV-274`) añade **Recuperación por guardianes M-de-N** para que una persona titular pueda designar identidades establecidas de Virvi Proof (por ejemplo, 3 de 5 personas de confianza o firmantes secundarios de su organización) capaces de autorizar el registro de UNA credencial de reemplazo nombrada si se pierden los dispositivos principales y el kit de recuperación sin conexión.

Los guardianes tienen **autoridad estrictamente limitada a aprobar recuperaciones**: nunca pueden emitir pruebas normales de identidad, jamás eluden la ventana de objeción del titular y no pueden sustituir la credencial de reemplazo.

## Invariantes de seguridad

1. **Aislamiento estricto de dominio y esquema**
   - Conjuntos de guardianes (`virvi-proof:guardian-set:v1`), aprobaciones (`virvi-proof:guardian-approval:v1`) y objeciones del titular (`virvi-proof:guardian-objection:v1`) usan dominios y etiquetas `kind` dedicados.
   - `verifyProof()` nunca acepta ninguno de estos artefactos como prueba de identidad humana (`canIssueNormalIdentityProof: false`).
2. **Quórum mínimo (`M >= 2`) y vínculo único a clave génesis**
   - `threshold` debe ser al menos `2` (`MIN_GUARDIAN_THRESHOLD = 2`) y como máximo `N` (`2 <= N <= 15`).
   - Cada designación se vincula tanto al `guardianIdentity` (URN) como a la huella inmutable SHA-384 `guardianGenesisFingerprint`.
   - El titular no puede designarse a sí mismo (`SUBJECT_CANNOT_BE_GUARDIAN`) y se rechazan URNs o huellas duplicadas (`DUPLICATE_GUARDIAN_FORBIDDEN`).
3. **Vínculo exacto a ceremonia y credencial de reemplazo**
   - Cada aprobación compromete `recoveryRequestId`, `guardianSetId`, `guardianSetHash`, `challengeNonce` y la credencial propuesta exacta (`credentialId`, `algorithm`, `keyFingerprint`), con una vigencia máxima de 7 días (`MAX_GUARDIAN_APPROVAL_TTL_SECONDS`).
4. **Ventana obligatoria de objeción del titular (`>= 48h`) y veto incondicional**
   - Todo conjunto exige `minHoldHours >= 48` (`canBypassHoldWindow: false`), contados recién desde `quorumReachedAt`.
   - Una **sola `GuardianRecoveryObjection` válida** firmada por cualquier credencial activa y no revocada del titular **veta la recuperación de forma incondicional** (`RECOVERY_OBJECTED_BY_OWNER`), incluso si coluden N de N guardianes.
5. **Resistencia ante DoS y detención ante solicitudes en conflicto**
   - Las aprobaciones falsificadas, vencidas, duplicadas o externas se aíslan en `rejectedApprovals` sin bloquear un quórum honesto.
   - Si existe otra aprobación activa válida dirigida a una `proposedCredential.keyFingerprint` distinta para el mismo titular, la recuperación se detiene en modo fallo cerrado (`CONFLICTING_RECOVERY_REQUESTS`).

## Ejemplo de verificación sin conexión

```ts
import { verifyGuardianRecoveryQuorum } from '@virvixr/proof-verify'

const result = await verifyGuardianRecoveryQuorum(guardianSet, approvals, {
  subjectManifest,
  guardianManifests,
  recoveryRequestId,
  proposedCredential,
  challengeNonce,
  minPolicyVersion: 2,
  objections,
  concurrentApprovals,
})

// result.executable === true solo tras M aprobaciones válidas distintas,
// sin objeciones válidas del titular, sin solicitudes en conflicto
// y una vez transcurrida la ventana mínima de >= 48 horas.
```

## Resumen del modelo de amenazas

| Amenaza | Mitigación |
|--------|------------|
| **M-de-N (o N-de-N) guardianes coludidos intentan apropiarse de la identidad** | Ventana obligatoria `>= 48h` desde `quorumReachedAt`; una sola objeción válida del titular veta la recuperación (`RECOVERY_OBJECTED_BY_OWNER`). |
| **Un guardián comprometido actúa solo** | `threshold >= 2` verificado criptográficamente (`GUARDIAN_THRESHOLD_TOO_LOW`). |
| **Un servidor comprometido cambia la clave de reemplazo tras las firmas** | Cada aprobación firma `proposedCredential.keyFingerprint`, `recoveryRequestId`, `guardianSetHash` y `challengeNonce` (`PROPOSED_CREDENTIAL_MISMATCH`). |
| **Reutilización de un conjunto de guardianes antiguo** | `policyVersion` monotónica verificada mediante `minPolicyVersion` (`POLICY_VERSION_STALE`). |
| **Spam de aprobaciones inválidas para bloquear la recuperación** | Se aíslan en `rejectedApprovals` y no impiden alcanzar un quórum honesto. |
| **Dos subgrupos de guardianes aprueban solicitudes rivales** | Se detiene automáticamente en fallo cerrado (`CONFLICTING_RECOVERY_REQUESTS`). |
