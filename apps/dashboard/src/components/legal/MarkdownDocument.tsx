import React from 'react';
import {
  Box,
  Link,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { parseMarkdown, type InlineNode } from './markdown.js';

/** Builds React elements, never HTML: text is a React child, so markup in the source shows as text */
const Inline: React.FC<{ nodes: InlineNode[] }> = ({ nodes }) => (
  <>
    {nodes.map((node, index) => {
      switch (node.type) {
        case 'bold':
          return (
            <strong key={index}>
              <Inline nodes={node.children} />
            </strong>
          );
        case 'code':
          return (
            <Box
              key={index}
              component="code"
              sx={{
                fontFamily: 'monospace',
                backgroundColor: 'action.hover',
                px: 0.5,
                borderRadius: 0.5,
              }}
            >
              {node.text}
            </Box>
          );
        case 'link':
          return (
            <Link
              key={index}
              href={node.href}
              {...(node.href.startsWith('mailto:')
                ? {}
                : { target: '_blank', rel: 'noopener noreferrer' })}
            >
              {node.text}
            </Link>
          );
        default:
          return <React.Fragment key={index}>{node.text}</React.Fragment>;
      }
    })}
  </>
);

/**
 * Renders the supported Markdown subset of `parseMarkdown` with MUI elements and theme tokens only (REV-176).
 * `skipFirstHeading1` leaves out the document's own title when the page shows it as its own `h1`.
 */
export const MarkdownDocument: React.FC<{ source: string; skipFirstHeading1?: boolean }> = ({
  source,
  skipFirstHeading1,
}) => {
  const blocks = parseMarkdown(source);
  let skipped = false;
  return (
    <Box data-testid="markdown-document">
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading': {
            if (block.level === 1 && skipFirstHeading1 && !skipped) {
              skipped = true;
              return null;
            }
            const variant = block.level === 1 ? 'h5' : block.level === 2 ? 'h6' : 'subtitle1';
            return (
              <Typography
                key={index}
                variant={variant}
                component={block.level === 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3'}
                sx={{ mt: 3, mb: 1, fontWeight: 600 }}
              >
                <Inline nodes={block.children} />
              </Typography>
            );
          }
          case 'paragraph':
            return (
              <Typography key={index} variant="body2" sx={{ mb: 1.5 }}>
                <Inline nodes={block.children} />
              </Typography>
            );
          case 'list':
            return (
              <Box key={index} component="ul" sx={{ mt: 0, mb: 1.5, pl: 3 }}>
                {block.items.map((item, itemIndex) => (
                  <Typography key={itemIndex} variant="body2" component="li" sx={{ mb: 0.5 }}>
                    <Inline nodes={item} />
                  </Typography>
                ))}
              </Box>
            );
          case 'table':
            return (
              <Box key={index} sx={{ mb: 1.5 }}>
                {/* Fixed layout and wrapping cells: a table never makes the page scroll sideways on a phone */}
                <Table size="small" sx={{ tableLayout: 'fixed', width: 1 }}>
                  <TableHead>
                    <TableRow>
                      {block.header.map((cell, cellIndex) => (
                        <TableCell
                          key={cellIndex}
                          sx={{ fontWeight: 600, verticalAlign: 'top', overflowWrap: 'anywhere' }}
                        >
                          <Inline nodes={cell} />
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {block.rows.map((row, rowIndex) => (
                      <TableRow key={rowIndex}>
                        {row.map((cell, cellIndex) => (
                          <TableCell
                            key={cellIndex}
                            sx={{ verticalAlign: 'top', overflowWrap: 'anywhere' }}
                          >
                            <Inline nodes={cell} />
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
            );
          default:
            return null;
        }
      })}
    </Box>
  );
};
