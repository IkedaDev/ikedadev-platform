---
description: Ejecuta la batería completa de validación de calidad, compilación Lite/Full, cero acoplamiento y tests en Rust, portal/bff y portal/web.
---

# Workflow `/validate` — Validación Integral de `ikedadev-platform`

Ejecuta todos los gates de calidad en orden desde la raíz del repositorio antes de dar por cerrada una tarea o abrir un PR:

// turbo-all

1. **Formato Rust (Workspace completo)**
```bash
cargo fmt --all -- --check
```

2. **Linting estricto Rust (Workspace + variantes Zero-Feature, Lite y Full del Monolito)**
```bash
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p ikeda-monolith --no-default-features --all-targets -- -D warnings
cargo clippy -p ikeda-monolith --no-default-features --features lite --all-targets -- -D warnings
cargo clippy -p ikeda-monolith --no-default-features --features full --all-targets -- -D warnings
```

3. **Verificación de Cero Acoplamiento entre Microservicios (`services/*-api`)**
```bash
python3 -c '
import json, subprocess, sys
meta = json.loads(subprocess.check_output(["cargo", "metadata", "--format-version", "1", "--no-deps"]))
api_names = {p["name"] for p in meta["packages"] if p["name"].endswith("-api")}
violations = []
for p in meta["packages"]:
    if p["name"] in api_names:
        for d in p["dependencies"]:
            if d["name"] in api_names:
                violations.append(p["name"] + " -> " + d["name"])
if violations:
    print("FORBIDDEN cross-service dependencies:", violations)
    sys.exit(1)
print("OK: zero cross-dependencies among services/*-api")
'
```

4. **Tests Rust (Workspace completo + Monolito Full)**
```bash
cargo test --workspace
cargo test -p ikeda-monolith --no-default-features --features full
```

5. **Typecheck y Tests de Seguridad del BFF (`portal/bff`)**
```bash
cd portal/bff && npx tsc --noEmit && npm test
```

6. **Typecheck y Build de Producción del Frontend (`portal/web`)**
```bash
cd portal/web && npx tsc --noEmit && npm run build
```

7. **Typecheck, Tests y Build del SDK TypeScript (`packages/sdk`)**
```bash
cd packages/sdk && npm run typecheck && npm test && npm run build
```

> **Criterio de éxito:** Todos los pasos deben finalizar con exit code `0` y sin warnings.
