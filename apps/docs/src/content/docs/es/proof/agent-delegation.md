---
title: Delegación acotada para agentes de IA (Fase 2)
description: Formato criptográfico, invariantes de aislamiento de alcance y modelo de amenazas para declaraciones delegadas de agentes de IA en Virvi Proof.
sidebar:
  order: 5
---

La Fase 2 de Virvi Proof (`LIV-274`) separa a nivel criptográfico las **pruebas de identidad firmadas por personas** de las **declaraciones delegadas de agentes de IA**. Un agente o asistente automatizado puede recibir una capacidad acotada en el tiempo, vinculada a una audiencia y revocable, sin poseer jamás la clave principal de firma de la persona ni poder suplantarla.

## Invariantes de seguridad

1. **Separación estricta de dominio y esquema**
   - Las concesiones se firman bajo `virvi-proof:agent-delegation-grant:v1` (`kind: "agent_delegation_grant"`).
   - Las declaraciones de agentes se firman bajo `virvi-proof:agent-statement:v1` (`kind: "agent_delegated_statement"`).
   - `verifyProof()` nunca acepta ninguno de estos objetos como una prueba de identidad humana Virvi Proof v1 o v2.
2. **Lista blanca fija de alcances (sin escalamiento de privilegios)**
   - Solo se permiten cuatro alcances estrechos: `agent:statement`, `agent:scene-assist`, `agent:event-announce` y `agent:content-draft`.
   - La verificación de identidad humana (`identity-verification`), el registro o revocación de credenciales, los cambios de política de seguridad, los vínculos externos, la recuperación y los comodines son rechazados incondicionalmente por el verificador sin conexión (`DELEGATION_SCOPE_FORBIDDEN`).
3. **No delegable (`delegable: false`)**
   - Cada concesión debe llevar literalmente `delegable: false`. Los agentes delegados no pueden emitir subdelegaciones (`DELEGATION_REDELEGATION_FORBIDDEN`).
4. **Separación de claves**
   - La clave delegada (`Ed25519`, `ML-DSA-65` o `ML-DSA-87`) debe tener una huella SHA-384 distinta de la clave humana que la autoriza (`DELEGATE_KEY_EQUALS_ISSUER`).
5. **Vigencia acotada y revocación**
   - La vigencia máxima de una concesión es de 90 días (`MAX_DELEGATION_TTL_SECONDS`).
   - Cada concesión incluye `revocationHandle` y `delegationId`; revocar la delegación o la credencial humana emisora invalida las declaraciones sin conexión.

## Ejemplo de verificación sin conexión

```ts
import { verifyAgentDelegatedStatement } from '@virvixr/proof-verify'

const result = await verifyAgentDelegatedStatement(statement, {
  manifest,
  expectedAudience: 'https://virvi.io',
  expectedScope: 'agent:event-announce',
  revokedDelegationIds: revokedSet,
})

// Siempre distinguible de una prueba humana:
// result.actorType === 'delegated_agent'
// result.canAuthorizeHumanIdentity === false
// result.canManageCredentials === false
```

## Resumen del modelo de amenazas

| Amenaza | Mitigación |
|--------|------------|
| **Una clave de agente comprometida intenta hacerse pasar por la persona** | Dominio y `kind` distintos rechazados por `verifyProof()`; el verificador siempre informa `actorType: "delegated_agent"` y `canAuthorizeHumanIdentity: false`. |
| **El agente intenta escalar privilegios o tomar control de credenciales** | Lista blanca explícita verificada en concesión y declaración; `canManageCredentials: false`; los endpoints de administración exigen WebAuthn humano reciente con UV. |
| **El agente subdelega a un tercero desconocido** | `delegable: false` protegido por firma canónica y verificador (`DELEGATION_REDELEGATION_FORBIDDEN`). |
| **Declaración robada reutilizada en otro servicio** | `audience` queda vinculada criptográficamente en concesión y declaración (`AUDIENCE_MISMATCH`). |
| **Agente revocado o vencido intenta seguir firmando** | TTL máximo de 90 días; `issuedAt` debe caer dentro de `[notBefore, expiresAt]`; la revocación de delegación o clave emisora falla cerrado. |
