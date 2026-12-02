# AYTool

Offline CLIs for the Aliyat content pipeline. Native import, cook and package logic lives in `AYResource` and `AYStorage`.

Audio authoring (2026-10-16): `import_tool` and `project_build_tool` support
`.performance.json` / `.chart.json` Cook to self-contained `.acb` PCM/event bundles.
ProjectBuild validates/hash-checks sample dependencies, supports loose/Pak output
and writes built-in piano attribution. The two tools stage adjacent piano Cook
samples and notices so relocation does not require the original engine asset path.
User sample references must be project Assets-relative. See
[`AudioContent`](../../AYDocs/sdk/contracts/audio.md#commonaudiocontent).

| EXE | Role |
|-----|------|
| `import_tool` | **P5 primary** — FBX/glTF/texture → cooked `.ay*` cache tree |
| `cook_tool` | **P4 primary** — cooked `.ay*` tree → `content.pak` + `resources.db` |
| `package_tool` | Low-level pak writer (`IPackageWriter`) |
| `index_tool` | Scan helper (`IResourceMetaIndex`; not the ship DB) |
| `project_init_tool` | Create the canonical standalone game project scaffold |
| `project_build_tool` | Project profile → CMake build + incremental cook cache + loose/Pak staging |

Offline 2D lip sync is available through [lip_sync.py](lip_sync/README.md).
The standalone Python modules handle mouth timing, analyzer adapters, and
portable JSON, PNG sequence and MP4 export from existing assets.

## project_init_tool

```bat
project_init_tool --output D:\Games\MyGame --name "My Game" ^
  --profile client-3d
```

The reusable implementation lives in `AYProject/ProjectScaffold.h`; this EXE
is only its command-line adapter. It refuses to merge into an existing path.
The generated presets point at the engine checkout's shared
`out/build/vcpkg_installed` tree and include Headless/Full Client content
validation tests.

## project_build_tool

```bat
project_build_tool --project <project-root> ^
  --profile BuildProfiles/windows-development.bld
```

The checked-in profile independently selects asset representation
(`raw`, `cook`, `exclude`) and storage (`loose`, `pak:<chunk>`). Cooked output
is stored under the configured content-addressed `.cookCache`; identical source
content, target, importer contract, and cook options are reused on later builds.
Use `--plan` to inspect the deterministic plan, `--cache-only`/`--no-cook` to
forbid conversion, or `--force-cook` to bypass cache hits. A successful code
build writes `.ayeditor/builds/last-success.json` for Editor Project Run.

When code is enabled, publication copies the configured executable and the
platform runtime libraries placed beside it by CMake/vcpkg. The generated
release profile starts from the package root with `-asset-root Content`.
Automation may append `--validate-startup` to verify the final staging directory
without opening a window.

On Windows, package-directory publication retries short-lived access/sharing
contention with a 250 ms retry budget and at most 26 attempts per operation.
Persistent failures include the phase, paths, OS error and attempt count.
Failed publication restores the old package; failed rollback retains `.previous`
for recovery on the next build. Backup cleanup after a committed publication is
reported as a warning. There is no non-atomic fallback or support for concurrent
builds targeting the same output directory.

## import_tool

```bat
import_tool --in <source.fbx> --out <assets_dir> [--force]
import_tool --in a.fbx --in b.fbx --out ayeditor_cache/assets
```

Aligns with `EditorShellDemo` / `EditorPlayRuntime::resolvePersistentCacheRoot()`:
`--out` should be the `assets\` directory under `ayeditor_cache`.

Core API: `AYResource/ImportJob.h` → `importAsset()` / `importAssetBatch()`.

Direct single and batch imports accept `--source-asset-root <dir>` for content
that resolves references from an asset root, such as audio charts. Recipe mode
uses the root stored in the recipe.

With particle authoring enabled, `.pfx` imports validate the effect and
its texture closure, preserve its Assets-relative filename and rewrite texture
paths. Use `--cook-textures` for publishing (lossless RGBA8 `.txr` + mipmaps);
dev imports can keep raw textures. Project profiles use `cookTextures:true`.
Missing/excluded dependencies and scene effect references fail preflight, and
texture bytes participate in the effect cache key. Particle scenes remain Loose.
See [ParticleLibrary](../AYParticle/examples/ParticleLibrary/README.md) for the
five-effect example and packaged playback verification.

### Reuse project authoring recipes (2026-10-21)

Use the same settings that the Editor stores outside disposable caches:

~~~bat
import_tool --project <project-root> --list-recipes
import_tool --project <project-root> --recipe source-<id> --force
import_tool --project <project-root> --recipe source-<id> --out <alternate-assets-root>
~~~

Recipe IDs are the names shown by --list-recipes. The shared AYResource reader
resolves project-relative source/output/root references; source identity,
namespace, coordinate/material settings and cook mode are retained.
Recipe mode accepts --force and --out overrides; mixed --in or settings flags
are errors, and AY_IMPORT_COOK_TEXTURES does not silently replace author data.
The CLI reads recipes; it does not rewrite them or notify another running
process's GPU cache. Use the Editor's reload/reimport workflow for a live Scene.

Windows uses a native wide command-line entry converted once to UTF-8.
The module-local AYTool_ImportRecipeChecks target runs genuine CLI imports,
including Chinese/space paths, recipe listing, complete settings, cache reuse,
invalid arguments, bad-source retention, repair and explicit output override.
The corresponding CTest name is AYTool_ImportRecipes. Outputs use fresh nonce
directories so earlier evidence remains available.

## cook_tool

```bat
cook_tool --assets <cooked_assets_root> --out <ship_dir> [-c zstd]
```

Runtime mount:

```cpp
ayt::resource::ResourceManager::instance().openDatabase("ship/resources.db");
// then load<T>("meshes/hero.msh") prefers pak via DB
```

Core API: `AYResource/CookShip.h` → `cookShipPackage()`.
