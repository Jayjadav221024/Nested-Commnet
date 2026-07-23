'use client';
import { createContext, useContext } from 'react';

export const CommentsContext = createContext(null);

export function useCommentsContext() {
  const ctx = useContext(CommentsContext);
  if (!ctx) throw new Error('useCommentsContext must be used within CommentsContext.Provider');
  return ctx;
}
