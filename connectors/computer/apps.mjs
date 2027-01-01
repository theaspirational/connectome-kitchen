/** Which programs the agent never works in, and what the person is told about some others. */
const NEVER_MAC = new Set(['com.apple.Terminal', 'com.googlecode.iterm2', 'dev.warp.Warp-Stable', 'dev.warp.Warp', 'net.kovidgoyal.kitty', 'org.alacritty', 'io.alacritty', 'com.github.wez.wezterm',
  'com.mitchellh.ghostty', 'co.zeit.hyper', 'org.tabby', 'com.raphaelamorim.rio', 'com.apple.ScriptEditor2', 'com.apple.Automator', 'com.apple.shortcuts', 'com.apple.systempreferences', 'com.apple.SystemPreferences',
  'com.apple.Settings', 'com.apple.keychainaccess', 'com.apple.Passwords', 'com.apple.SecurityAgent', 'com.apple.UserNotificationCenter', 'com.apple.osascript', 'com.apple.loginwindow', 'com.apple.AppStore', 'com.apple.installer', 'com.apple.DiskUtility', 'com.apple.MigrateAssistant',
  'com.1password.1password', 'com.agilebits.onepassword7', 'com.bitwarden.desktop', 'com.lastpass.LastPass', 'com.lastpass.lastpassmacdesktop', 'com.dashlane.dashlanephonefinal', 'com.dashlane.Dashlane', 'org.keepassxc.keepassxc',
  'me.proton.pass.electron', 'com.nordpass.macos.NordPass', 'in.sinew.Enpass-Desktop', 'com.trycua.driver', 'com.apple.Spotlight', 'com.raycast.macos', 'com.runningwithcrayons.Alfred', 'com.apple.ActivityMonitor', 'com.apple.Console'].map(id => id.toLowerCase()));
/** Whatever has one of these in its name is taken for a terminal. */
const TERMINALS = /terminal|[a-z]term(?:-[a-z]+)?$|^(?:dev\.warp\.|com\.termius|termius)/iu;
const NEVER_LINUX = /^(?:ptyxis(?:-.*)?|sakura|wave|guake|tilda|contour|rio|cool-retro-.*|deepin-.*-?manager|settings|snap-store|synaptic|gdebi.*|mintinstall|pamac.*|dconf-editor|byobu|blackbox|pinentry.*|.*askpass|krunner|rofi|ulauncher|albert|mate-control-center|unity-control-center|gnome-disks|gparted|bitwarden.*|1password.*|kgx|gnome-console|konsole|yakuake|kitty|alacritty|wezterm(?:-gui)?|ghostty|tilix|terminator|foot(?:client)?|st|u?rxvt|tabby|warp|hyper|gnome-control-center|systemsettings5?|xfce4-settings-manager|seahorse|kwalletmanager5?|keepassxc|keepass2?|enpass|proton-pass|nordpass|cua-driver|zenity|kdialog|osascript|polkit-.*|gcr-prompter|gnome-shell|plasmashell|nm-connection-editor|software-properties-gtk|gnome-software|plasma-discover)$/iu;
/** Programs that run others: to allow one of them would be to allow all of these. */
const SHARED_LINUX = /^(?:python[\d.]*|perl[\d.]*|ruby[\d.]*|node(?:js)?|bun|deno|gjs(?:-console)?|java|mono(?:-sgen)?|wine(?:64)?(?:-preloader)?|(?:ba|da|z|fi)?sh|env|flatpak|bwrap|snap|electron\d*)$/iu;
const BROWSERS = /^(?:com\.google\.Chrome.*|com\.apple\.Safari.*|org\.mozilla\..*|com\.microsoft\.edgemac.*|com\.brave\.Browser.*|company\.thebrowser\..*|org\.chromium\.Chromium|com\.operasoftware\..*|com\.vivaldi\..*|ai\.perplexity\.comet|google-chrome.*|chrome|chromium.*|firefox.*|msedge|microsoft-edge.*|brave.*|opera|vivaldi.*|epiphany|org\.gnome\.Epiphany)$/iu;
const FILES = /^(?:com\.apple\.finder|nautilus|org\.gnome\.Nautilus|dolphin|nemo|caja|thunar|pcmanfm(?:-qt)?)$/iu;
const EDITORS = /^(?:com\.microsoft\.VSCode.*|com\.vscodium|com\.todesktop\..*|com\.jetbrains\..*|com\.apple\.dt\.Xcode|dev\.zed\.Zed.*|com\.sublimetext\..*|com\.exafunction\.windsurf|com\.google\.antigravity.*|code|codium|cursor|zed(?:-editor)?|windsurf|idea.*|pycharm.*|webstorm.*|goland.*|clion.*|rider.*|studio|emacs.*)$/iu;

/** Why the agent does not work in this one, or undefined. */
export function never({ id, name = '', file = '' }) {
  // Linux says so of a program whose file an update has replaced: then its name proves nothing.
  if (/ \(deleted\)$/u.test(file)) return 'It was updated while it runs, so what it is cannot be told. Your person closes it and opens it again.';
  const program = file.split('/').pop(), last = String(id).split('.').pop();
  if (/terminal/iu.test(name) || TERMINALS.test(program) || TERMINALS.test(last) || TERMINALS.test(String(id)) || NEVER_MAC.has(String(id).toLowerCase()) || NEVER_LINUX.test(program) || NEVER_LINUX.test(last))
    return 'It is one of the programs that the agent never works in: terminals, system settings, password managers and what installs or scripts things.';
  if (SHARED_LINUX.test(program)) return 'It runs on ' + program + ', which other programs run on too, so it cannot be allowed by itself.';
  return undefined;
}
/** What the person ought to know of this one before they say yes. */
export function caution({ id, file = '' }) {
  const names = [String(id), file.split('/').pop()];
  if (names.some(name => BROWSERS.test(name))) return 'This is a web browser: the agent will see and can use everything that you are signed in to there.';
  if (names.some(name => FILES.test(name))) return 'This shows all your files: the agent could open, move and delete them there.';
  if (names.some(name => EDITORS.test(name))) return 'This program can run commands, so the agent could do there everything that your account can do.';
  return undefined;
}
