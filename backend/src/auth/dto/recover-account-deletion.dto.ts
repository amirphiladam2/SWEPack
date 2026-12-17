import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class RecoverAccountDeletionDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  @MaxLength(256)
  recoveryToken!: string;
}
