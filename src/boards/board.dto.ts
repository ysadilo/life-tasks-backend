export class CreateBoardDto {
  name!: string;
  shared?: boolean;
  /** Emails to invite; ignored for a personal board. */
  invites?: string[];
  /** Life area names in the creator's language; omitted/empty seeds the defaults. */
  lifeAreas?: string[];
}

export class InviteDto {
  email!: string;
}

export class RenameBoardDto {
  name!: string;
}

export class TransferOwnershipDto {
  /** userId of the member who becomes owner. */
  userId!: string;
}
