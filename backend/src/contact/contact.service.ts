import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { CreateContactMessageDto } from './dto/create-contact-message.dto';

/**
 * Saves messages from the website's Contact us form in contact_messages. Nothing
 * else happens yet: no email and no screen in the app (where the team reads them
 * is still to be decided). The sender's details are not written to the logs.
 */
@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(private readonly prisma: PrismaService) {}

  async receive(dto: CreateContactMessageDto): Promise<void> {
    // The hidden field was filled in: a bot. It gets the same answer as a person.
    if (dto.website?.trim()) {
      this.logger.warn('Contact form message dropped: the hidden field was filled in');
      return;
    }
    const saved = await this.prisma.contactMessage.create({
      data: {
        topic: dto.topic,
        name: dto.name,
        email: dto.email,
        company: dto.company ?? null,
        phone: dto.phone ?? null,
        message: dto.message,
        page: dto.page ?? null,
      },
      select: { id: true },
    });
    this.logger.log(`Contact form message ${saved.id} saved (${dto.topic})`);
  }
}
