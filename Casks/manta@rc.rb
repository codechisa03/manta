cask "manta@rc" do
  arch arm: "arm64", intel: "x64"

  version "1.4.36-rc.3"
  sha256 arm:   "563b6b14323fc9d5489299c82442d514bc12cabffc9d06d3964ed572af4b3955",
         intel: "457088c7021f07de1a419197f7b2bd00092741ad4727d4fef3d86af38a6831e7"

  url "https://github.com/stablyai/manta/releases/download/v#{version}/manta-macos-#{arch}.dmg"
  name "Manta RC"
  desc "IDE for orchestrating AI coding agents across terminals and worktrees"
  homepage "https://manta.dev/"

  livecheck do
    url "https://github.com/stablyai/manta"
    regex(/^v?(\d+(?:\.\d+)+-rc\.\d+)$/i)
    strategy :github_releases do |json, regex|
      json.map do |release|
        next if release["draft"]
        next unless release["prerelease"]

        match = release["tag_name"]&.match(regex)
        next if match.blank?

        match[1]
      end
    end
  end

  # Use Manta’s prerelease-aware updater between frequent RCs.
  auto_updates true
  conflicts_with cask: "manta"
  depends_on macos: :ventura

  app "Manta.app"

  # Expose the symlink-resolving bundled CLI on PATH so headless hosts can use manta serve without the in-app installer.
  binary "#{appdir}/Manta.app/Contents/Resources/bin/manta"

  # depends_on can't say 13.4, and Homebrew upgrades auto_updates casks past the in-app updater's macOS gate.
  preflight_steps do
    run "/bin/sh", args: [
      "-c",
      'case "$(/usr/bin/sw_vers -productVersion)" in 13|13.[0-3]|13.[0-3].*) ' \
      'echo "Manta needs macOS 13.4 or later. Update macOS to upgrade Manta." >&2; exit 1;; esac',
    ]
  end

  # Zap app-created ~/.manta and Electron userData for a clean uninstall.
  zap trash: [
    "~/.manta",
    "~/Library/Application Support/Manta",
    "~/Library/Caches/com.stablyai.manta",
    "~/Library/Caches/com.stablyai.manta.ShipIt",
    "~/Library/HTTPStorages/com.stablyai.manta",
    "~/Library/Preferences/com.stablyai.manta.plist",
    "~/Library/Saved Application State/com.stablyai.manta.savedState",
  ]
end
