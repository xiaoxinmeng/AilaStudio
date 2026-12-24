# Aila Studio packaging

Requirements: Windows x64, .NET Framework 4.x `csc.exe`, Microsoft.Web.WebView2 NuGet package, and Inno Setup 6. The release owner runs these steps from a checkout that already contains the bundled `native/build/runtime/python` and WebView2 binaries.

1. Build `native/build/AilaStudio.exe` with `native/build_native.ps1`.
2. Assemble a clean `build/package/AilaStudio` stage containing the native output (excluding logs and old launchers), `web`, `server` (excluding user data), `docs`, `licenses`, `VERSION`, `manifest.json`, `README.md`, `LICENSE`, and `engine.example.json`.
3. Compile the installer: `ISCC.exe packaging/AilaStudio.iss /DStageDir=<absolute-stage> /DOutDir=<absolute-output>`.
4. Create the portable archive: `python -B packaging/build_portable.py --stage <stage> --out <release>/AilaStudio-0.3.2-win-x64-portable.zip`.
5. Verify the installer in an isolated directory and compare installed payload hashes with the stage. Extract the portable ZIP and verify each entry byte-for-byte against the same stage.

Release packages carry no user data, logs, inference engine, model weights, Git, or signing certificate.
