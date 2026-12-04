{
  description = "ai-sessions - browse and search Claude Code, OpenCode, and Codex sessions";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    # Private repo: bun can't fetch git+ssh deps inside the build sandbox, so Nix fetches it at eval time.
    functools = {
      url = "git+ssh://git@github.com/ethan-seal/functools";
      flake = false;
    };
  };

  outputs = { self, nixpkgs, functools }:
    let
      supportedSystems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
    in
    {
      packages = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          gitSha = if self ? rev then self.rev else if self ? dirtyRev then self.dirtyRev else "unknown";
        in
        {
          default = pkgs.stdenv.mkDerivation {
            pname = "ai-sessions";
            version = "2.0.0";
            src = ./.;

            nativeBuildInputs = [ pkgs.makeWrapper ];

            installPhase = ''
              runHook preInstall

              grep -qF '${functools.rev}' bun.lock || {
                echo "functools rev in flake.lock (${functools.rev}) differs from bun.lock; run: nix flake update functools" >&2
                exit 1
              }

              mkdir -p $out/lib/ai-sessions/node_modules
              cp -r src package.json $out/lib/ai-sessions/
              cp -r ${functools} $out/lib/ai-sessions/node_modules/functools
              printf '%s\n' '{"gitSha":"${gitSha}"}' > $out/lib/ai-sessions/build-info.json

              mkdir -p $out/bin
              makeWrapper ${pkgs.bun}/bin/bun $out/bin/ai-sessions \
                --add-flags "run $out/lib/ai-sessions/src/index.ts"

              runHook postInstall
            '';

            meta = {
              description = "Browse and search Claude Code, OpenCode, and Codex sessions";
              license = pkgs.lib.licenses.mit;
              mainProgram = "ai-sessions";
            };
          };
        });

      devShells = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.biome
              pkgs.bun
            ];
          };
        });
    };
}
