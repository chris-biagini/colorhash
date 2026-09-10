#!/usr/bin/env python3
"""Independent verifier for colorhash palette.json. Stdlib only.

Ports the color math from lab.html's CORE block (sRGB/OKLab, Machado 2009
protan/deutan severity table, Brettel/Vienot/Mollon 1997 tritanopia, WCAG
2.1 contrast) so the printed scores and bgText can be re-derived from
nothing but the exported hex list, independently of the lab's own JS.

Usage: check_palette.py <path-to-palette.json>
Exit 0 on OK, 1 if any FAIL line was printed. WARN lines never affect the
exit code.
"""
import json, math, os, re, sys, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))


def fnv1a(s):
    h = 0x811c9dc5
    for b in unicodedata.normalize("NFC", s).encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


# ---------- sRGB / OKLab math (ported from lab.html CORE, lines 362-404) ----------
def s2l(v):
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def l2s(v):
    return 12.92 * v if v <= 0.0031308 else 1.055 * (v ** (1 / 2.4)) - 0.055


def clamp01(v):
    return 0.0 if v < 0 else 1.0 if v > 1 else v


def cbrt(x):
    return math.copysign(abs(x) ** (1 / 3), x)


def lin_to_oklab(r, g, b):
    l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )


def oklab_to_lin(L, a, b):
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    return (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )


def lch_to_lab(L, C, h):
    return (L, C * math.cos(math.radians(h)), C * math.sin(math.radians(h)))


def lab_to_lch(L, a, b):
    h = math.degrees(math.atan2(b, a))
    if h < 0:
        h += 360
    return L, math.hypot(a, b), h


def in_gamut(rgb):
    return all(-1e-4 <= v <= 1 + 1e-4 for v in rgb)


def lin_to_hex(lin):
    return "#" + "".join(f"{round(l2s(clamp01(v)) * 255):02x}" for v in lin)


def hex_to_lin(hx):
    n = int(hx[1:], 16)
    return (s2l(((n >> 16) & 255) / 255), s2l(((n >> 8) & 255) / 255), s2l((n & 255) / 255))


def max_chroma(L, h):
    lo, hi = 0.0, 0.42
    for _ in range(24):
        mid = (lo + hi) / 2
        if in_gamut(oklab_to_lin(*lch_to_lab(L, mid, h))):
            lo = mid
        else:
            hi = mid
    return lo


def lch_to_lin(L, C, h):
    c = min(C, max_chroma(L, h))
    return tuple(clamp01(v) for v in oklab_to_lin(*lch_to_lab(L, c, h)))


def dist(a, b):
    return math.dist(a, b)


# ---------- Machado (2009) severity table, transcribed verbatim from
# lab.html's MACHADO (v6 artifact lines 835-875 / current lab.html 420-460).
# Note: scoreSurfaces' projections() sweep uses machadoMat for protan/deutan
# only; tritan is simulated via Brettel below (see projections() in
# lab.html). The tritan rows are transcribed anyway for fidelity with the
# source table, even though this checker's scoring path does not call them.
MACHADO = {
    "protan": [
        [1, 0, -0, 0, 1, 0, -0, -0, 1],
        [0.856167, 0.182038, -0.038205, 0.029342, 0.955115, 0.015544, -0.00288, -0.001563, 1.00444],
        [0.734766, 0.334872, -0.069637, 0.05184, 0.919198, 0.028963, -0.004928, -0.004209, 1.00914],
        [0.630323, 0.465641, -0.095964, 0.069181, 0.890046, 0.040773, -0.006308, -0.007724, 1.01403],
        [0.539009, 0.579343, -0.118352, 0.082546, 0.866121, 0.051332, -0.007136, -0.011959, 1.0191],
        [0.458064, 0.679578, -0.137642, 0.092785, 0.846313, 0.060902, -0.007494, -0.016807, 1.0243],
        [0.38545, 0.769005, -0.154455, 0.100526, 0.829802, 0.069673, -0.007442, -0.02219, 1.02963],
        [0.319627, 0.849633, -0.169261, 0.106241, 0.815969, 0.07779, -0.007025, -0.028051, 1.03508],
        [0.259411, 0.923008, -0.18242, 0.110296, 0.80434, 0.085364, -0.006276, -0.034346, 1.04062],
        [0.203876, 0.990338, -0.194214, 0.112975, 0.794542, 0.092483, -0.005222, -0.041043, 1.04627],
        [0.152286, 1.05258, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.052],
    ],
    "deutan": [
        [1, 0, -0, 0, 1, 0, -0, -0, 1],
        [0.866435, 0.177704, -0.044139, 0.049567, 0.939063, 0.01137, -0.003453, 0.007233, 0.99622],
        [0.760729, 0.319078, -0.079807, 0.090568, 0.889315, 0.020117, -0.006027, 0.013325, 0.992702],
        [0.675425, 0.43385, -0.109275, 0.125303, 0.847755, 0.026942, -0.00795, 0.018572, 0.989378],
        [0.605511, 0.52856, -0.134071, 0.155318, 0.812366, 0.032316, -0.009376, 0.023176, 0.9862],
        [0.547494, 0.607765, -0.155259, 0.181692, 0.781742, 0.036566, -0.01041, 0.027275, 0.983136],
        [0.498864, 0.674741, -0.173604, 0.205199, 0.754872, 0.039929, -0.011131, 0.030969, 0.980162],
        [0.457771, 0.731899, -0.18967, 0.226409, 0.731012, 0.042579, -0.011595, 0.034333, 0.977261],
        [0.422823, 0.781057, -0.203881, 0.245752, 0.709602, 0.044646, -0.011843, 0.037423, 0.974421],
        [0.392952, 0.82361, -0.216562, 0.263559, 0.69021, 0.046232, -0.01191, 0.040281, 0.97163],
        [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
    ],
    "tritan": [
        [1, 0, -0, 0, 1, 0, -0, -0, 1],
        [0.92667, 0.092514, -0.019184, 0.021191, 0.964503, 0.014306, 0.008437, 0.054813, 0.93675],
        [0.89572, 0.13333, -0.02905, 0.029997, 0.9454, 0.024603, 0.013027, 0.104707, 0.882266],
        [0.905871, 0.127791, -0.033662, 0.026856, 0.941251, 0.031893, 0.01341, 0.148296, 0.838294],
        [0.948035, 0.08949, -0.037526, 0.014364, 0.946792, 0.038844, 0.010853, 0.193991, 0.795156],
        [1.01728, 0.027029, -0.044306, -0.006113, 0.958479, 0.047634, 0.006379, 0.248708, 0.744913],
        [1.105, -0.046633, -0.058363, -0.032137, 0.971635, 0.060503, 0.001336, 0.317922, 0.680742],
        [1.19321, -0.109812, -0.083402, -0.058496, 0.97941, 0.079086, -0.002346, 0.403492, 0.598854],
        [1.25773, -0.139648, -0.118081, -0.078003, 0.975409, 0.102594, -0.003316, 0.501214, 0.502102],
        [1.27886, -0.125333, -0.153531, -0.084748, 0.957674, 0.127074, -0.000989, 0.601151, 0.399838],
        [1.25553, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
    ],
}


def machado_mat(vtype, s):
    T = MACHADO[vtype]
    x = min(1.0, max(0.0, s)) * 10
    i = min(9, int(math.floor(x)))
    f = x - i
    A, B = T[i], T[i + 1]
    return [A[k] * (1 - f) + B[k] * f for k in range(9)]


def apply_mat(M, lin):
    r, g, b = lin
    return tuple(
        clamp01(v)
        for v in (M[0] * r + M[1] * g + M[2] * b, M[3] * r + M[4] * g + M[5] * b, M[6] * r + M[7] * g + M[8] * b)
    )


# ---------- Brettel, Vienot, Mollon (1997) tritanopia — identical to the
# lab's BRETTEL_TRITAN and Task 4's exact constants. ----------
BRETTEL_TRITAN = {
    "m1": [1.01277, 0.13548, -0.14826, -0.01243, 0.86812, 0.14431, 0.07589, 0.80500, 0.11911],
    "m2": [0.93678, 0.18979, -0.12657, 0.06154, 0.81526, 0.12320, -0.37562, 1.12767, 0.24796],
    "n": [0.03901, -0.02788, -0.01113],
}


def brettel_tritan(lin):
    r, g, b = lin
    P = BRETTEL_TRITAN
    dotn = r * P["n"][0] + g * P["n"][1] + b * P["n"][2]
    m = P["m1"] if dotn >= 0 else P["m2"]
    return (m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b)


def brettel_tritan_at(lin, s):
    # Severity = linear lerp toward the projection (libDaltonLens semantics),
    # matching lab.html's brettelTritanAt exactly.
    p = brettel_tritan(lin)
    return tuple(v * (1 - s) + p[i] * s for i, v in enumerate(lin))


# ---------- WCAG 2.1 relative luminance + contrast ratio (lab.html 483-493) ----------
def rel_lum(hx):
    r, g, b = hex_to_lin(hx)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(a, b):
    hi, lo = sorted([rel_lum(a), rel_lum(b)], reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def bg_text_for(bg_hex):
    black, white = contrast_ratio(bg_hex, "#000000"), contrast_ratio(bg_hex, "#ffffff")
    return ("#000000", black) if black >= white else ("#ffffff", white)


# ---------- surfaces / bands (Task 5, lab.html 504-529) ----------
# Fix round (Task 12): this hardcoded a light floor of 0.40. lab.html's actual default
# is DEFAULT_LIGHT_FLOOR = 0.30 (bandsFor(0.30)), and the light floor is also a taste
# axis the lab can tune per palette -- so a fixed constant here silently drifted from
# whatever the page actually used, and every lightFg re-derivation warned as a result
# (up to 0.1021 dEok on a real emission). The floor now travels with the export
# (generator.lightFloor, added in emitPalette); DEFAULT_LIGHT_FLOOR is only the
# fallback for a legacy palette that predates that field.
DEFAULT_LIGHT_FLOOR = 0.30
# led ceiling 0.80 (was 0.95): hardware-derived 2026-08-23 -- see the comment on
# bandsFor in lab.html. Must match lab.html's bandsFor or every led cell warns.
BANDS = {"light": (DEFAULT_LIGHT_FLOOR, 0.62), "dark": (0.60, 0.90), "led": (0.32, 0.80)}
FINAL_SEVS = [round((i + 1) / 10, 1) for i in range(10)]


def band_l(band, t):
    return band[0] + t * (band[1] - band[0])


def build_projections(sevs):
    # Mirrors lab.html's projections(sevs): normal, then Machado protan/deutan
    # at each severity, then Brettel tritan at each severity.
    projs = [lambda lin: lin]
    for s in sevs:
        Mp, Md = machado_mat("protan", s), machado_mat("deutan", s)
        projs.append(lambda lin, Mp=Mp: apply_mat(Mp, lin))
        projs.append(lambda lin, Md=Md: apply_mat(Md, lin))
    for s in sevs:
        projs.append(lambda lin, s=s: tuple(clamp01(v) for v in brettel_tritan_at(lin, s)))
    return projs


def score_surface(hexes, projs):
    # Worst-case (min pairwise) OKLab distance for one rendered surface, swept
    # over every projection — mirrors scoreSurfaces' per-surface reduction in
    # lab.html, scoped to a single surface's hex list.
    labs = [[lin_to_oklab(*p(hex_to_lin(hx))) for p in projs] for hx in hexes]
    worst = float("inf")
    for i in range(len(labs)):
        for j in range(i + 1, len(labs)):
            best = min(dist(a, b) for a, b in zip(labs[i], labs[j]))
            if best < worst:
                worst = best
    return worst


# ---------- personal marginalised worst pair (spec 7.7, Task 12 ruling) ----------
# Ports lab.html's margWorstFromHex exactly: personalProjections/rgSevPrior/pairDist,
# sourced from the EXPORTED HEX (not L/C/h), so this reproduces observer.worstPair
# bit-for-bit rather than to within 8-bit quantisation. NOT the same quantity or scale
# as scores.worst above (population-wide, raw dEok, unweighted) -- this is the personal,
# severity-weighted-expectation metric the packer actually optimises against, in
# threshold units.
BASE_ND = [4.51, 1.90, 1.90]
STONE_KC = {"L": 0.1465, "a": 0.2884, "b": 0.5419}
ND_REF_DEG = 2.0
SUBTENSE = {"id": 2.0, "light": 0.4, "dark": 0.4, "led": 2.06}
LED_L_WEIGHT = 0.60
SURFACES = ["id", "light", "dark", "led"]
NIGHTLIGHT_K = 4000


def size_inflation(deg):
    def f(r):
        return (1 + r / deg) / (1 + r / ND_REF_DEG)
    return [f(STONE_KC["L"]), f(STONE_KC["a"]), f(STONE_KC["b"])]


def axis_thresholds(surface):
    inf = size_inflation(SUBTENSE[surface])
    base = [BASE_ND[0] * LED_L_WEIGHT, BASE_ND[1], BASE_ND[2]] if surface == "led" else BASE_ND
    return [base[i] * inf[i] for i in range(3)]


AXIS_T = {s: axis_thresholds(s) for s in SURFACES}


def warm_white_point(kelvin):
    t = kelvin / 100
    r = 255 if t <= 66 else 329.698727446 * (t - 60) ** -0.1332047592
    g = (99.4708025861 * math.log(t) - 161.1195681661) if t <= 66 \
        else 288.1221695283 * (t - 60) ** -0.0755148492
    b = 255 if t >= 66 else (0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307)
    m = [clamp01(v / 255) for v in (r, g, b)]
    return lambda lin, m=m: tuple(clamp01(lin[i] * m[i]) for i in range(3))


def personal_projections(fit):
    Mp, Md = machado_mat("protan", fit["protan"]), machado_mat("deutan", fit["deutan"])
    return [
        lambda lin: lin,
        lambda lin, Mp=Mp: apply_mat(Mp, lin),
        lambda lin, Md=Md: apply_mat(Md, lin),
        lambda lin, t=fit["tritan"]: tuple(clamp01(v) for v in brettel_tritan_at(lin, t)),
        warm_white_point(NIGHTLIGHT_K),
    ]


def rg_sev_prior(s, ratio):
    return {"protan": ratio * s, "deutan": s, "tritan": 0.0}


def candidate_surface_labs_from_hex(cell_hex, projs):
    # cell_hex: {"id": hex, "light": hex, "dark": hex, "led": hex}. Flat [L,a,b, ...]
    # over surfaces x projections, in the SAME order pairDist/margWorstFromHex assume.
    out = []
    for s in SURFACES:
        lin = hex_to_lin(cell_hex[s])
        for p in projs:
            out.extend(lin_to_oklab(*p(lin)))
    return out


def marg_pair_dist(a, b, n_proj):
    # Mirrors lab.html's pairDist: min over {surfaces} x {projections}, threshold-
    # normalised per axis. a/b must come from the SAME projection set.
    if len(a) != len(b):
        raise ValueError(f"projection-set mismatch: {len(a)} vs {len(b)}")
    best = float("inf")
    for i in range(0, len(a), 3):
        surface = SURFACES[(i // 3 // n_proj)]
        t = AXIS_T[surface]
        dL = (a[i] - b[i]) * 100 / t[0]
        da = (a[i + 1] - b[i + 1]) * 100 / t[1]
        db = (a[i + 2] - b[i + 2]) * 100 / t[2]
        d2 = dL * dL + da * da + db * db
        if d2 < best:
            best = d2
    return math.sqrt(best)


def marg_worst_from_hex(cells, marg_sev, weights, ratio):
    # cells: list of {"id": hex, "light": hex, "dark": hex, "led": hex} (already
    # remapped from the exported bg/lightFg/darkFg/led field names).
    per_sev = []
    proj_lens = []
    for w, s in zip(weights, marg_sev):
        if w < 1e-6:
            per_sev.append(None)
            proj_lens.append(0)
            continue
        projs = personal_projections(rg_sev_prior(s, ratio))
        per_sev.append([candidate_surface_labs_from_hex(c, projs) for c in cells])
        proj_lens.append(len(projs))
    worst = float("inf")
    for i in range(len(cells)):
        for j in range(i + 1, len(cells)):
            acc = 0.0
            for k, w in enumerate(weights):
                if w < 1e-6:
                    continue
                acc += w * marg_pair_dist(per_sev[k][i], per_sev[k][j], proj_lens[k])
            if acc < worst:
                worst = acc
    return worst


HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def hex_ok(hx):
    return isinstance(hx, str) and bool(HEX_RE.match(hx))


def main(path):
    pal = json.load(open(path))
    vec = json.load(open(os.path.join(HERE, "vectors.json")))
    failures, warnings = [], []

    # A pre-rev-8 lab.html never emitted an observer block. Scoring such a file with
    # defaults would print a plausible-looking wrong number -- the exact failure mode
    # this whole project has been fighting. Fail loudly instead.
    observer = pal.get("observer")
    if observer is None:
        sys.exit("palette.json has no observer block: emitted by a pre-rev-8 lab. "
                 "Re-run the quiz; this checker cannot reproduce the page's metric "
                 "without the severity distribution.")
    for key in ("margSev", "sevWeights", "rgSevRatio", "worstPair", "worstPairUnits"):
        if key not in observer:
            sys.exit(f"observer block is missing {key!r}")
    if abs(sum(observer["sevWeights"]) - 1.0) > 1e-3:
        sys.exit("observer.sevWeights is not a distribution")

    # (1) hash vectors
    for v in vec["hash"]:
        h = fnv1a(v["input"])
        if f"{h:08x}" != v["fnv1a32"] or h % 12 != v["mod12"]:
            failures.append(f"hash vector {v['input']!r}")

    # (2) structure
    n_hash = pal.get("hash", {}).get("n")
    n_cells = len(pal.get("cells", []))
    if n_hash != n_cells:
        failures.append(f"hash.n ({n_hash!r}) != len(cells) ({n_cells})")

    # (3) hex validity: all five fields match ^#[0-9a-f]{6}$
    cells = pal.get("cells", [])
    for i, cell in enumerate(cells):
        for field in ("bg", "bgText", "lightFg", "darkFg", "led"):
            if not hex_ok(cell.get(field)):
                failures.append(f"cell {i} field {field!r} invalid hex: {cell.get(field)!r}")

    # (4) scores: recompute per-surface worst-case from the five hex columns
    #     as-is (identity=bg, lightFg=lightFg, darkFg=darkFg, led=led) under
    #     normal + Machado P/D sweep 0.1..1.0 + Brettel tritan sweep;
    #     abs(recomputed*100 - printed) <= 0.15 per surface.
    projs = build_projections(FINAL_SEVS)
    field_for_surface = {"identity": "bg", "lightFg": "lightFg", "darkFg": "darkFg", "led": "led"}
    scores = pal.get("scores", {})
    for surface, field in field_for_surface.items():
        hexes = [c.get(field) for c in cells]
        if not hexes or not all(hex_ok(h) for h in hexes):
            continue  # already flagged under (3); skip scoring on bad hex
        worst100 = score_surface(hexes, projs) * 100
        printed = scores.get(surface)
        if printed is None:
            failures.append(f"scores.{surface} missing")
            continue
        delta = abs(worst100 - printed)
        if delta > 0.15:
            failures.append(
                f"score {surface}: recomputed {worst100:.3f} vs printed {printed} (delta {delta:.3f} > 0.15)"
            )

    # (4a) scores.worst must be the minimum of the four per-surface scores. It was
    #      ungated until 2026-08-21 -- perturbing it by +0.5 passed the whole check,
    #      because the loop above only reads the four named surfaces and never the
    #      field derived from them. A derived value nobody recomputes is a value that
    #      can drift silently, which is the failure class this checker exists to catch.
    per_surface = [scores.get(s) for s in field_for_surface]
    printed_worst = scores.get("worst")
    if printed_worst is None:
        failures.append("scores.worst missing")
    elif all(v is not None for v in per_surface):
        expected_worst = min(per_surface)
        if abs(expected_worst - printed_worst) > 1e-9:
            failures.append(
                f"scores.worst: printed {printed_worst} is not the min of the four "
                f"per-surface scores ({expected_worst})"
            )

    # (4b) observer.worstPair: the personal marginalised worst pair (spec 7.7) --
    # a different quantity and scale from (4)'s scores, sourced from the SAME
    # hex-quantised surfaces so it should agree with the page EXACTLY, not just to
    # within a tolerance. If it disagrees, that's the checker-vs-page lockstep
    # failure spec 4.5 exists to catch -- report it, don't widen the gate.
    if all(hex_ok(c.get(f)) for c in cells for f in ("bg", "lightFg", "darkFg", "led")) and cells:
        hex_cells = [
            {"id": c["bg"], "light": c["lightFg"], "dark": c["darkFg"], "led": c["led"]}
            for c in cells
        ]
        recomputed = marg_worst_from_hex(
            hex_cells, observer["margSev"], observer["sevWeights"], observer["rgSevRatio"]
        )
        printed = observer["worstPair"]
        delta = abs(recomputed - printed)
        if delta > 1e-3:
            failures.append(
                f"observer.worstPair: recomputed {recomputed:.6f} vs printed {printed} "
                f"(delta {delta:.6f} > 0.001)"
            )

    # (5) bgText: recompute both polarities' WCAG contrast; printed must be argmax.
    for i, cell in enumerate(cells):
        if not hex_ok(cell.get("bg")):
            continue
        text, _ratio = bg_text_for(cell["bg"])
        printed_text = (cell.get("bgText") or "").lower()
        if printed_text != text:
            failures.append(f"cell {i} bgText {cell.get('bgText')!r} != higher-contrast polarity {text!r}")

    # warning-only: re-derive light/dark/led from the bg hex via BANDS
    # formulas and report drift > 0.01 dEok (catches variantsFor/exporter
    # disagreement — does not fail the check).
    #
    # The light floor travels with the export (generator.lightFloor) since it's a taste
    # axis the lab can tune per palette, not a fixed constant. Fall back to
    # DEFAULT_LIGHT_FLOOR (0.30, the lab's own default) for a legacy palette that
    # predates the field -- NOT the old hardcoded 0.40, which was the bug.
    light_floor = pal.get("generator", {}).get("lightFloor")
    if light_floor is None:
        light_floor = DEFAULT_LIGHT_FLOOR
    bands = {**BANDS, "light": (light_floor, BANDS["light"][1])}
    for i, cell in enumerate(cells):
        if not hex_ok(cell.get("bg")):
            continue
        L, C, h = lab_to_lch(*lin_to_oklab(*hex_to_lin(cell["bg"])))
        t = clamp01((L - 0.42) / 0.46)
        derived = {
            "lightFg": lch_to_lin(band_l(bands["light"], t), max(C, 0.07), h),
            "darkFg": lch_to_lin(band_l(bands["dark"], t), max(C, 0.07), h),
            # Identity chroma preserved, matching surfaceColors' led band in lab.html.
            # This was a flat 0.40 until 2026-08-21, left behind when the lab switched
            # to preserving C. It never warned, because every lab-PACKED cell sits near
            # C=0.40 on the lattice, so the drift stayed under the 0.01 gate. Petroff 10's
            # low-chroma greys (#94a4a2, #717581) are the first cells to expose it.
            "led": lch_to_lin(band_l(bands["led"], t), C, h),
        }
        for field, dlin in derived.items():
            if not hex_ok(cell.get(field)):
                continue
            d = dist(lin_to_oklab(*dlin), lin_to_oklab(*hex_to_lin(cell[field])))
            if d > 0.01:
                warnings.append(
                    f"cell {i} {field}: BANDS re-derivation drift {d:.4f} dEok (bg={cell['bg']}, printed={cell[field]})"
                )

    # if vectors.json's palette field is non-null (post-Task 15), deep-equal
    if vec.get("palette") is not None:
        if pal != vec["palette"]:
            failures.append("palette.json does not deep-equal vectors.json['palette']")

    for f in failures:
        print("FAIL", f)
    for w in warnings:
        print("WARN", w)
    print("OK" if not failures else f"{len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
