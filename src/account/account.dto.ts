// ponytail: belongs in @app/shared next to the FE's DeleteAccountInput; local until that package has it.
export class DeleteAccountDto {
  /** boardId → userId of the member who becomes owner; every other owned board is deleted. */
  handOverTo?: Record<string, string>;
}
