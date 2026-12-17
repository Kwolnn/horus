// System update check: Windows Update (software + drivers), graphics drivers, CPU / BIOS info.
// Read-only: it only searches and compares; installing is left to Windows Update / the GPU maker.
// Works without admin rights on any Windows 10/11 PC.
const { execFile } = require('child_process');

const DRIVER_PAGE = {
  nvidia: 'https://www.nvidia.com/en-us/geforce/drivers/',
  amd: 'https://www.amd.com/en/support/download/drivers.html',
  intel: 'https://www.intel.com/content/www/us/en/support/detect.html',
};

// One hidden PowerShell run collects everything as JSON.
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$gpus = @(Get-CimInstance Win32_VideoController | Where-Object { $_.PNPDeviceID -like 'PCI\\*' } | ForEach-Object {
  @{ name = $_.Name; version = $_.DriverVersion; date = $(if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { '' }); vendor = $_.PNPDeviceID.Substring(8, 4) }
})
$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$maker = (Get-CimInstance Win32_ComputerSystem).Manufacturer
$wu = @(); $wuOk = $true
try {
  $s = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
  $r = $s.Search("IsInstalled=0 and IsHidden=0")
  foreach ($u in $r.Updates) { $wu += @{ title = $u.Title; driver = ($u.Type -eq 2) } }
} catch { $wuOk = $false }
$reboot = $false
try { $reboot = (New-Object -ComObject Microsoft.Update.SystemInfo).RebootRequired } catch {}
@{ gpus = $gpus; cpu = "$cpu".Trim(); bios = @{ version = $bios.SMBIOSBIOSVersion; date = $(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { '' }) }; maker = "$maker".Trim(); wu = $wu; wuOk = $wuOk; reboot = $reboot } | ConvertTo-Json -Depth 4 -Compress
`;

function collect() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 4 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 },
      (err, out) => {
        if (err && !out) return reject(err);
        try { resolve(JSON.parse(String(out).trim())); } catch (e) { reject(e); }
      });
  });
}

const VENDOR = { '10DE': 'nvidia', '1002': 'amd', '8086': 'intel' };

// Windows driver version 32.0.16.2147 -> NVIDIA version 621.47
function nvidiaVersion(v) {
  const p = String(v).split('.');
  if (p.length < 4) return null;
  const d = (p[2] + p[3].padStart(4, '0')).slice(-5);
  return `${d.slice(0, 3)}.${d.slice(3)}`;
}

let nvProducts = null; // NVIDIA's product list, fetched only when an NVIDIA card is present
async function nvidiaLatest(name) {
  if (!nvProducts) {
    const xml = await (await fetch('https://www.nvidia.com/Download/API/lookupValueSearch.aspx?TypeID=3')).text();
    nvProducts = [...xml.matchAll(/<LookupValue ParentID="(\d+)"[^>]*>\s*<Name>([^<]+)<\/Name>\s*<Value>(\d+)<\/Value>/g)].map((m) => ({ psid: m[1], name: m[2].trim(), pfid: m[3] }));
  }
  const clean = name.replace(/^NVIDIA\s+/i, '').trim().toLowerCase();
  const p = nvProducts.find((x) => x.name.toLowerCase() === clean);
  if (!p) return null;
  const u = `https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/AjaxDriverService.php?func=DriverManualLookup&psid=${p.psid}&pfid=${p.pfid}&osID=57&languageCode=1033&isWHQL=1&dch=1&sort1=0&numberOfResults=1`;
  const j = await (await fetch(u)).json();
  return j?.IDS?.[0]?.downloadInfo?.Version || null;
}

const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const monthsOld = (date) => (date ? (Date.now() - new Date(date).getTime()) / (30.4 * 864e5) : 0);

async function check() {
  const raw = await collect();
  const gpus = [];
  for (const g of [].concat(raw.gpus || [])) {
    const vendor = VENDOR[String(g.vendor).toUpperCase()] || 'other';
    const gpu = { name: g.name, vendor, date: g.date, version: g.version, page: DRIVER_PAGE[vendor] || null, state: 'ok' };
    if (vendor === 'nvidia') {
      gpu.version = nvidiaVersion(g.version) || g.version;
      try {
        gpu.latest = await nvidiaLatest(g.name);
        if (gpu.latest && newer(gpu.latest, gpu.version)) gpu.state = 'update';
      } catch {}
      if (!gpu.latest && monthsOld(g.date) > 6) gpu.state = 'old';
    } else if (monthsOld(g.date) > 12) {
      gpu.state = 'old'; // AMD / Intel have no public "latest version" lookup: flag old drivers
    }
    gpus.push(gpu);
  }
  const wu = [].concat(raw.wu || []);
  return {
    at: Date.now(),
    windows: { ok: raw.wuOk !== false, updates: wu, drivers: wu.filter((u) => u.driver).length, reboot: !!raw.reboot },
    gpus,
    cpu: raw.cpu,
    bios: { ...raw.bios, maker: raw.maker },
    pending: wu.length + gpus.filter((g) => g.state === 'update').length,
  };
}

module.exports = { check };
