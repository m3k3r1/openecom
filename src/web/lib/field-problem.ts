/**
 * The two attributes of a control a problem is about: it is marked as invalid
 * and points to the element that says why. Both are left out while `wrong` is
 * false. Spread it on the control.
 */
export function problemProps(wrong: boolean, problemId: string) {
  return { 'aria-invalid': wrong ? true : undefined, 'aria-describedby': wrong ? problemId : undefined } as const;
}
