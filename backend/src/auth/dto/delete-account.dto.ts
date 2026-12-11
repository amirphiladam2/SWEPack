import { Equals, IsBoolean } from 'class-validator';

export class DeleteAccountDto {
  @IsBoolean()
  @Equals(true, {
    message: 'You must explicitly confirm permanent account deletion.',
  })
  confirmed!: boolean;
}
