---
title: Identidades organizacionales (Fase 2)
description: Formato criptográfico, autorización independiente por miembro, firma acotada por rol, registros de auditoría encadenados por hash y modelo de amenazas para identidades organizacionales en Virvi Proof.
sidebar:
  order: 8
---

La Fase 2 de Virvi Proof (`LIV-274`) introduce **Identidades organizacionales**: identidades raíz persistentes para organizaciones cuyos integrantes se **autorizan de forma independiente** con capacidades acotadas por rol, en lugar de compartir una sola clave privada organizacional.

Cuando un miembro firma un lanzamiento, anuncio o declaración de anfitrión de evento en nombre de la organización, cualquier verificador puede comprobar sin conexión tanto:
1. La autorización firmada por la organización que otorga a ese miembro específico un rol y alcance acotados, como
2. La firma personal post-cuántica NIST FIPS 204 del propio miembro (`ML-DSA-65` / `ML-DSA-87`).

## Invariantes de seguridad

1. **Sin clave privada compartida (rendición de cuentas y revocación independientes)**
   - Cada miembro firma con sus propias credenciales personales post-cuánticas bajo una `OrgMemberAuthorization` (`virvi-proof:org-member-auth:v1`).
   - Revocar el `authorizationId` o `revocationHandle` de un miembro que se retira invalida su autoridad de inmediato sin rotar las claves del resto del equipo.
2. **Aislamiento estricto de dominio y esquema**
   - Autorizaciones (`virvi-proof:org-member-auth:v1`), declaraciones (`virvi-proof:org-statement:v1`) y eventos de auditoría (`virvi-proof:org-audit-event:v1`) usan dominios y `kind` distintos y son rechazados por `verifyProof()` como pruebas personales.
   - El verificador siempre devuelve `actorType: "org_member"`, `canImpersonateOrgRoot: false` y `canAuthorizePersonalIdentity: false`.
3. **Aislamiento rol-a-alcance (`ORG_ROLE_ALLOWED_SCOPES`)**
   - `org_admin`: `org:announcement`, `org:release`, `org:event-host`, `org:audit-report`, `org:policy-change`
   - `org_publisher`: `org:announcement`, `org:release`, `org:event-host`
   - `org_host`: `org:event-host`, `org:announcement`
   - `org_auditor`: `org:audit-report`
   - Cualquier alcance fuera del rol falla cerrado (`ORG_SCOPE_EXCEEDS_ROLE`).
4. **No delegable y vigencia acotada**
   - Exige `delegable: false` (`ORG_REDELEGATION_FORBIDDEN`), tope máximo de 365 días (`MAX_ORG_AUTH_TTL_SECONDS`), vínculo a `memberGenesisFingerprint` SHA-384 y verificación de `policyVersion` monotónica.
5. **Auditoría PQ encadenada por hash y recuperación organizacional**
   - Cada evento de gobernanza queda encadenado mediante SHA-384 (`seq`, `prevEventHash`, `eventHash`) y firmado con PQ (`verifyOrgAuditTrail()`).
   - La recuperación de la raíz organizacional se integra directamente con la [Recuperación por guardianes M-de-N](/docs/es/proof/guardian-recovery/) con ventana mínima de 48 horas.

## Ejemplo de verificación sin conexión

```ts
import { verifyOrgStatement, verifyOrgAuditTrail } from '@virvixr/proof-verify'

const result = await verifyOrgStatement(statement, {
  orgManifest,
  memberManifest,
  expectedOrgIdentity: orgUrn,
  expectedRole: 'org_publisher',
  expectedScope: 'org:release',
  expectedContentSha256: releaseTarballSha256,
  minPolicyVersion: 2,
  revokedAuthorizationIds: revokedSet,
})

const audit = await verifyOrgAuditTrail(auditEvents, {
  orgIdentity: orgUrn,
  actorManifests: { [orgUrn]: orgManifest },
})
```
