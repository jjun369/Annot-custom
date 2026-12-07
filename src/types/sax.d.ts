declare module 'sax' {
  interface Tag {
    name: string;
    attributes: Record<string, string>;
  }

  interface Parser {
    onopentag?: (tag: Tag) => void;
    onclosetag?: (name: string) => void;
    ontext?: (value: string) => void;
    oncdata?: (value: string) => void;
    ondoctype?: () => void;
    onerror?: (error: Error) => void;
    write: (value: string) => Parser;
    close: () => Parser;
  }

  export function parser(strict: boolean, options: { strictEntities: boolean; position: boolean }): Parser;
}
