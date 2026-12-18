"""Scratch scenes for trying the extension (F5 in the extension repo opens this folder).

Setup once: `uv sync` in this folder. The extension picks up .venv/bin/manimgl itself.
"""
from manimlib import *


class SquareToCircle(InteractiveScene):
    def construct(self):
        # Make a square
        square = Square()
        self.play(ShowCreation(square))

        # Turn it into a circle
        circle = Circle().set_fill(BLUE, 0.5)
        self.play(ReplacementTransform(square, circle))

        # Label it
        label = Text("circle").next_to(circle, DOWN)
        self.play(Write(label))
        self.wait()


class GraphScene(InteractiveScene):
    def construct(self):
        # Axes
        axes = Axes((-3, 3), (-2, 2))
        self.play(ShowCreation(axes))

        # Plot
        graph = axes.get_graph(np.sin, color=YELLOW)
        self.play(ShowCreation(graph))
        self.wait()
