export interface Tr {
  (text: string): string;
  (text: TemplateStringsArray, ...values: unknown[]): string;
}
/** English when given the dictionary, French with null. */
export function makeTr(dict: Readonly<Record<string, string>> | null): Tr;
