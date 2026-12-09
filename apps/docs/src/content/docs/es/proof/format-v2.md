---
title: Especificación Virvi Proof Formato v2 (Poscuántico)
description: Pruebas híbridas WebAuthn + NIST FIPS 204 ML-DSA (ML-DSA-65 / ML-DSA-87) y pruebas poscuánticas independientes con enlace anti-degradación y verificación sin conexión.
---

**Virvi Proof Formato v2** amplía la especificación canónica [Virvi Proof Format v1](/docs/proof/format-v1/) (que permanece congelada en inglés como referencia normativa) con **firmas poscuánticas reales NIST FIPS 204 (`ML-DSA-65` y `ML-DSA-87`) verificables sin conexión**, manteniendo 100% de compatibilidad con artefactos v1.

Cada prueba v2 puede verificarse **100% sin conexión** en navegadores y Node.js 20+ usando `@virvixr/proof-verify` y un Manifiesto de Claves Públicas v2 descargado, sin llamadas de red y sin necesidad de confiar en los servidores de Virvi.

## Garantías de diseño

1. **Verificación híbrida estricta con AND (`signatureType: "hybrid"`):** combina una aserción clásica **WebAuthn** respaldada por hardware (`ES256`, `ES384`, `EdDSA` o `RS256` con `UP = 1` y `UV = 1`) con una o más firmas **NIST FIPS 204 `ML-DSA-65`** (NIST Nivel 3, equivalente a la seguridad cuántica de 192 bits de SHA-384) o **`ML-DSA-87`** (NIST Nivel 5 / CNSA 2.0). La verificación solo es válida si **ambas** piernas —la WebAuthn clásica **y** cada firma ML-DSA declarada— se verifican contra claves activas no revocadas del manifiesto.
2. **Modo poscuántico independiente (`signatureType: "pq"`):** compatible con firmantes fuera del navegador, flujos CLI/sin conexión y futuros autenticadores de hardware PQ nativos.
3. **Compromiso anti-degradación (`requiredSignatures`):** cada objetivo de firma (`{ type, credentialId, algorithm, keyFingerprint }`) se incrusta en el JSON canónico RFC 8785 firmado por **todas** las piernas. Quitar la co-firma PQ, cambiar algoritmos o reproducir una aserción v2 como artefacto v1 invalida matemáticamente las firmas restantes.
4. **Frontera honesta de custodia de claves en navegador:** los autenticadores FIDO2/WebAuthn actuales todavía no ejecutan ML-DSA en enclaves de hardware. Virvi deriva el par ML-DSA en el navegador a partir de una semilla de 32 bytes envuelta localmente mediante **WebAuthn PRF (`HKDF-SHA-384` → `AES-256-GCM`)** o una **frase de paso (`PBKDF2-SHA-384`, 600,000 iteraciones → `AES-256-GCM`)**, y borra a cero la semilla y la clave privada de la memoria inmediatamente después de firmar. Los servidores de Virvi **nunca** ven la semilla, la clave privada ni la frase de paso en texto claro.
5. **Política obligatoria de verificador (`requirePostQuantum`):** cualquier verificador, creador de retos en vivo o titular de identidad puede exigir `requirePostQuantum: true` para rechazar pruebas clásicas v1 (`POST_QUANTUM_REQUIRED`).

## Algoritmos poscuánticos compatibles

| Algoritmo | Nivel NIST | Clave pública | Firma | Tamaño JSON híbrido típico | Fragmento `#proof=` |
| --- | --- | --- | --- | --- | --- |
| **`ML-DSA-65`** *(Recomendado)* | Nivel 3 (192 bits, parejo a SHA-384) | 1,952 bytes | 3,309 bytes | ~5.9 KB | ~7.9 KB |
| **`ML-DSA-87`** *(CNSA 2.0)* | Nivel 5 (256 bits) | 2,592 bytes | 4,627 bytes | ~7.7 KB | ~10.3 KB |

## Verificación sin conexión con `@virvixr/proof-verify`

```ts
import { verifyProof } from '@virvixr/proof-verify'

const result = await verifyProof(proofJson, {
  manifest,                // Manifiesto de Claves Públicas v2 descargado (cero llamadas de red)
  requirePostQuantum: true // Opcional: rechaza pruebas v1 solo clásicas
})

// result.overallStatus: 'valid' | 'valid_expired' | 'valid_credential_revoked' | 'invalid'
// result.securityLevel: 'hybrid_pq' | 'pq_only' | 'classical' | null
```

Consulta la [especificación completa en inglés](/docs/proof/format-v2/) para ver el esquema JSON completo y las cadenas de separación de dominio (`virvi-proof:artifact:v2`, `virvi-proof:pq-key:v2`, `virvi-proof:event:v2`).
