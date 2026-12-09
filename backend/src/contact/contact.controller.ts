import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Public } from '@/auth/decorators/public.decorator';
import { ContactService } from './contact.service';
import { CreateContactMessageDto } from './dto/create-contact-message.dto';

/**
 * POST /api/contact, the website's Contact us form. Open to anyone, so it has its
 * own small rate limit per address (server.ts) and a hidden field for bots.
 */
@Public()
@Controller('contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async send(@Body() dto: CreateContactMessageDto): Promise<{ success: true }> {
    await this.contact.receive(dto);
    return { success: true };
  }
}
