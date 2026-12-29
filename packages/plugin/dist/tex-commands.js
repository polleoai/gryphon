"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TEX_ENVIRONMENTS = exports.TEX_COMMANDS = void 0;
/**
 * The TeX commands and environments a formula in an answer may use. Obsidian's MathJax also knows commands that open an
 * address, set styles, load packages or define new commands (\href, \style, \require, \def, …), so this is a list of
 * what is allowed. Anything that isn't here is shown as it was written.
 */
const w = (s) => s.trim().split(/\s+/);
exports.TEX_COMMANDS = new Set(w(`
alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega
Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega digamma aleph beth gimel daleth hbar hslash ell wp Re Im imath jmath partial nabla infty emptyset varnothing angle measuredangle sphericalangle
sum prod coprod int iint iiint oint bigcup bigcap bigsqcup bigvee bigwedge bigoplus bigotimes bigodot biguplus
frac dfrac tfrac cfrac binom dbinom tbinom sqrt over choose atop
pm mp times div cdot ast star circ bullet oplus ominus otimes oslash odot dagger ddagger amalg wr diamond triangle triangleleft triangleright bigcirc cap cup uplus sqcap sqcup vee wedge land lor lnot neg setminus smallsetminus
le leq leqslant ge geq geqslant lt gt ll gg lll ggg ne neq equiv sim simeq approx approxeq cong doteq propto prec succ preceq succeq subset supset subseteq supseteq subsetneq supsetneq nsubseteq nsupseteq sqsubseteq sqsupseteq in ni notin mid nmid parallel nparallel perp models vdash dashv vDash asymp bowtie smile frown lesssim gtrsim lessgtr triangleq
to gets mapsto longmapsto leftarrow rightarrow leftrightarrow Leftarrow Rightarrow Leftrightarrow longleftarrow longrightarrow longleftrightarrow Longleftarrow Longrightarrow Longleftrightarrow uparrow downarrow updownarrow Uparrow Downarrow Updownarrow nearrow searrow swarrow nwarrow hookleftarrow hookrightarrow leftharpoonup leftharpoondown rightharpoonup rightharpoondown rightleftharpoons leftrightharpoons iff implies impliedby leadsto rightsquigarrow xrightarrow xleftarrow nrightarrow nleftarrow nRightarrow
forall exists nexists therefore because top bot Box square blacksquare Diamond lozenge checkmark clubsuit diamondsuit heartsuit spadesuit flat natural sharp surd prime backprime complement mho
left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr bigm Bigm langle rangle lfloor rfloor lceil rceil lbrace rbrace lbrack rbrack lvert rvert lVert rVert vert Vert backslash ulcorner urcorner llcorner lrcorner
hat widehat bar overline underline vec dot ddot dddot tilde widetilde acute grave check breve mathring overbrace underbrace overrightarrow overleftarrow overset underset stackrel substack boxed cancel bcancel xcancel not phantom hphantom vphantom smash
mathrm mathbf mathit mathbb mathcal mathfrak mathscr mathsf mathtt boldsymbol bm pmb text textbf textit textrm textsf texttt textnormal operatorname displaystyle textstyle scriptstyle scriptscriptstyle rm bf it cal limits nolimits
sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth exp log ln lg det dim ker hom deg arg gcd lcm min max inf sup lim liminf limsup argmin argmax Pr bmod pmod mod pod
quad qquad enspace thinspace dots ldots cdots vdots ddots dotsb dotsc dotsi dotsm dotso colon hline cr nonumber notag degree
begin end
`));
exports.TEX_ENVIRONMENTS = new Set(w(`
matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix smallmatrix cases array align align* aligned alignat alignat* alignedat equation equation* gather gather* gathered split multline multline*
`));
