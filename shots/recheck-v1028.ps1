Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile('D:\item\mditor\shots\v1028-final-window.png')

# The slider is a 1px rect stroked in (93,97,103) = --border mixed at 35%. In THIS frame
# it occupies x=825..913, y=421..699 (in the archived frame it was y=93..376). It is not
# minimap ink, so exclude by colour rather than by fixed columns -- the position moves.
$border = '93,97,103'

function RGBS($x, $y) { $p = $src.GetPixel($x, $y); return "$($p.R),$($p.G),$($p.B)" }
function Luma($x, $y) { $p = $src.GetPixel($x, $y); return [int](0.299 * $p.R + 0.587 * $p.G + 0.114 * $p.B) }

# --- slider extent by its own border colour (self-locating, not assumed) ---
$ys = @()
for ($y = 90; $y -le 785; $y++) {
  $n = 0
  for ($x = 825; $x -le 913; $x++) { if ((RGBS $x $y) -eq $border) { $n++ } }
  if ($n -ge 80) { $ys += $y }
}
Write-Output "slider top/bottom border rows (>=80 border px in the row): $($ys -join ',')"
$xs = @()
for ($x = 824; $x -le 914; $x++) {
  $n = 0
  for ($y = 90; $y -le 785; $y++) { if ((RGBS $x $y) -eq $border) { $n++ } }
  if ($n -ge 100) { $xs += "x=$x($n)" }
}
Write-Output "slider left/right border columns (>=100 border px in the column): $($xs -join ' ')"

# --- max ink right edge, excluding border-coloured pixels ---
$maxX = -1; $maxY = -1
for ($y = 90; $y -le 785; $y++) {
  for ($x = 913; $x -ge 826; $x--) {
    if ((Luma $x $y) -ge 42 -and (RGBS $x $y) -ne $border) {
      if ($x -gt $maxX) { $maxX = $x; $maxY = $y }
      break
    }
  }
}
Write-Output "max ink right edge (border-coloured pixels excluded) = x=$maxX at y=$maxY   (ink bound 911 => last legal pixel 910)"

# --- min ink left edge ---
$minX = 9999; $minY = -1
for ($y = 90; $y -le 785; $y++) {
  for ($x = 826; $x -le 913; $x++) {
    if ((Luma $x $y) -ge 42 -and (RGBS $x $y) -ne $border) {
      if ($x -lt $minX) { $minX = $x; $minY = $y }
      break
    }
  }
}
Write-Output "min ink left edge  = x=$minX at y=$minY   (expected 829 = canvas 825 + PAD_X 4)"

# --- per-row ink runs, border excluded, for the 7 prose rows ---
function RowProfile($y0, $y1) {
  $n = 913 - 825 + 1
  $mask = New-Object bool[] $n
  for ($y = $y0; $y -le $y1; $y++) {
    for ($x = 825; $x -le 913; $x++) {
      $i = $x - 825
      if ((Luma $x $y) -ge 42 -and (RGBS $x $y) -ne $border) { $mask[$i] = $true }
    }
  }
  $runs = @(); $in = $false; $len = 0; $seams = 0; $lo = -1; $hi = -1
  for ($i = 0; $i -lt $n; $i++) {
    if ($mask[$i]) {
      if ($lo -lt 0) { $lo = 825 + $i }
      $hi = 825 + $i
      if (-not $in) { if ($runs.Count -gt 0) { $seams++ }; $in = $true; $len = 1 } else { $len++ }
    } elseif ($in) { $in = $false; $runs += $len }
  }
  return @{ runs = $runs; seams = $seams; lo = $lo; hi = $hi }
}
Write-Output '--- prose rows re-measured with the slider border excluded ---'
$prose = @(
  @{ name = 'L3-intro';  y0 = 114; y1 = 128; want = '13,14,47' },
  @{ name = 'L7-cjk1';   y0 = 158; y1 = 174; want = '65,10' },
  @{ name = 'L9-eng';    y0 = 184; y1 = 208; want = '6,10,10,6,10,9,6,8,3' },
  @{ name = 'L11-short'; y0 = 218; y1 = 226; want = '12' },
  @{ name = 'L13-long';  y0 = 236; y1 = 260; want = '76' },
  @{ name = 'L15-ind';   y0 = 270; y1 = 278; want = '69' },
  @{ name = 'L63-tail';  y0 = 690; y1 = 696; want = '76' }
)
foreach ($p in $prose) {
  $r = RowProfile $p.y0 $p.y1
  $got = ($r.runs -join ',')
  Write-Output ("{0} y={1}-{2} runs=[{3}] seams={4} x={5}..{6} same-as-archived={7}" -f $p.name, $p.y0, $p.y1, $got, $r.seams, $r.lo, $r.hi, ($got -eq $p.want))
}
$src.Dispose()
