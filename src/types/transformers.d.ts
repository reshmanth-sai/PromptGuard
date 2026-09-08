declare module '@xenova/transformers' {
  export const env: any;
  export function pipeline(task: string, model?: string, options?: any): Promise<any>;
  export class PreTrainedModel {
    static from_pretrained(pretrained_model_name_or_path: string, options?: any): Promise<any>;
  }
  export class AutoTokenizer {
    static from_pretrained(pretrained_model_name_or_path: string, options?: any): Promise<any>;
  }
}
