import { z } from 'zod';

export const MAXIMUM_PAGE_SIZE = 100;

/** `?page=0&size=20`. Pages start at 0, like the frontend's tables. */
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(0).default(0),
  size: z.coerce.number().int().min(1).max(MAXIMUM_PAGE_SIZE).default(20),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;

/**
 * One page of results, in the shape of Spring Boot's Page, which the frontend
 * was written against (src/types/members.ts).
 */
export type Page<Item> = {
  content: Item[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
};

export function buildPage<Item>(
  content: Item[],
  totalElements: number,
  pageQuery: PageQuery,
): Page<Item> {
  return {
    content,
    totalElements,
    totalPages: Math.ceil(totalElements / pageQuery.size),
    number: pageQuery.page,
    size: pageQuery.size,
  };
}

/** Prisma's skip/take for this page. */
export function toSkipTake(pageQuery: PageQuery): { skip: number; take: number } {
  return { skip: pageQuery.page * pageQuery.size, take: pageQuery.size };
}
