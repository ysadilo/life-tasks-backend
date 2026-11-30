import { Body, Controller, Delete, HttpCode, UseGuards } from '@nestjs/common';
import { AccountService } from './account.service';
import { DeleteAccountDto } from './account.dto';
import { Auth0AuthGuard } from '../auth/auth0-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';

@Controller('me')
@UseGuards(Auth0AuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService) {}

  /** Deletes the caller's account. Signing in again afterwards starts a fresh, empty one. */
  @Delete()
  @HttpCode(204)
  async remove(@CurrentUser() userId: string, @Body() dto: DeleteAccountDto) {
    await this.account.remove(userId, dto?.handOverTo);
  }
}
